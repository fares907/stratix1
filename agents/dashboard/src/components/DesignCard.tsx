"use client";

import { useState } from "react";
import { Person } from "./ui";
import { supabase } from "@/lib/supabase";
import { ago } from "@/lib/time";
import type { Agent, Approval } from "@/lib/types";

// تصميم من أحمد للفرجة بس. الـ sandbox الفاضي بيقفل السكريبتات واللينكات، والقرار هنا مابيغيّرش الموقع.
export function DesignCard({ design, agent }: { design: Approval; agent?: Agent }) {
  const pending = design.status === "pending";
  const [open, setOpen] = useState(pending);
  const [wide, setWide] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const html = typeof design.payload.html === "string" ? design.payload.html : "";
  const idea = typeof design.payload.idea === "string" ? design.payload.idea : "";

  async function decide(status: "approved" | "rejected", redo = false) {
    setBusy(true);
    setError(null);
    if (redo) {
      const { error } = await supabase().from("tasks").insert({
        agent_id: "developer", title: `نسخة معدّلة: ${design.summary.replace(/^تصميم للعرض: /, "")}`, details: note,
        status: "todo", source: "chairman", action: "make_design", args: { base: design.id, note },
      });
      if (error) { setBusy(false); setError(error.message); return; }
    }
    const { error } = await supabase().from("approvals")
      .update({ status, decision_note: note || null, decided_at: new Date().toISOString() }).eq("id", design.id).eq("status", "pending");
    setBusy(false);
    if (error) setError(error.message);
  }

  return (
    <div className="panel need">
      <div className="row between">
        <Person name={agent?.name ?? design.agent_id} title={agent?.title} department={agent?.department} size="sm" />
        <span className="faint">{pending ? ago(design.created_at) : design.status === "rejected" ? "مش عاجبك" : "عجبك"}</span>
      </div>
      <p className="need-text">{design.summary}</p>
      {idea && <p className="muted" style={{ marginTop: 0 }}>{idea}</p>}
      <div className="row" style={{ marginBottom: 10 }}>
        <button onClick={() => setOpen(o => !o)}>{open ? "اقفل العرض" : "افتح العرض"}</button>
        {open && <button className="ghost" onClick={() => setWide(w => !w)}>{wide ? "شكل الموبايل" : "شكل الكمبيوتر"}</button>}
      </div>
      {open && (
        <div style={{ overflowX: "auto", marginBottom: 12 }}>
          <iframe
            title={design.summary}
            sandbox=""
            srcDoc={html}
            style={{ display: "block", marginInline: "auto", border: "1px solid var(--line)", borderRadius: 16, height: "70vh", width: wide ? 1100 : "min(100%, 390px)" }}
          />
        </div>
      )}
      {design.decision_note && <p className="muted">ملاحظتك: {design.decision_note}</p>}
      {pending && (
        <>
          <label htmlFor={`note-${design.id}`}>عايز تغيّر فيه إيه؟ (اختياري)</label>
          <input id={`note-${design.id}`} value={note} onChange={e => setNote(e.target.value)} />
          {error && <p className="error">{error}</p>}
          <div className="row" style={{ marginTop: 8 }}>
            <button className="primary" disabled={busy} onClick={() => decide("approved")}>عجبني</button>
            <button disabled={busy || !note.trim()} onClick={() => decide("rejected", true)}>عدّله</button>
            <button className="ghost" disabled={busy} onClick={() => decide("rejected")}>مش عاجبني</button>
          </div>
        </>
      )}
    </div>
  );
}
