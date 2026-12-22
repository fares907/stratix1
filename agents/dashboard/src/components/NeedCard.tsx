"use client";

import { useState } from "react";
import { Person } from "./ui";
import { ago } from "@/lib/time";
import { supabase } from "@/lib/supabase";
import type { Agent, Approval } from "@/lib/types";

// حاجة الفريق محتاجها منك (مش رسالة محتاجة موافقة): إيه هي، وزرارين.
export function NeedCard({ need, agent }: { need: Approval; agent?: Agent }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const details = typeof need.payload.details === "string" ? need.payload.details : "";
  const link = /^https:\/\/github\.com\/\S+$/.test(details) ? details : null;
  const admin = need.payload.link === "https://stratix.website/admin";
  const reply = /^الرد جاهز، انسخه وابعته: ([\s\S]+)$/.exec(details)?.[1];
  const [copied, setCopied] = useState(false);

  async function close(status: "approved" | "rejected") {
    setBusy(true);
    const { error } = await supabase().from("approvals")
      .update({ status, decided_at: new Date().toISOString() }).eq("id", need.id).eq("status", "pending");
    setBusy(false);
    if (error) setError(error.message);
  }

  return (
    <div className="panel need">
      <div className="row between">
        <Person name={agent?.name ?? need.agent_id} title={agent?.title} department={agent?.department} size="sm" />
        <span className="faint">{ago(need.created_at)}</span>
      </div>
      <p className="need-text">{need.summary}</p>
      {details && !link && !details.startsWith("[") && <p className="muted" style={{ marginTop: 0 }}>{details}</p>}
      {error && <p className="error">{error}</p>}
      {need.kind === "need" ? (
        <div className="row">
          {link && <a className="btn primary" href={link} target="_blank" rel="noreferrer">افتح على GitHub</a>}
          {reply && <button className="primary" onClick={() => void navigator.clipboard.writeText(reply).then(() => setCopied(true))}>{copied ? "اتنسخ" : "انسخ الرد"}</button>}
          {admin && <a className="btn" href="/admin">افتح لوحة الحجوزات</a>}
          <button className={link || reply ? "" : "primary"} disabled={busy} onClick={() => close("approved")}>اتعملت</button>
          <button className="ghost" disabled={busy} onClick={() => close("rejected")}>مش محتاجينها</button>
        </div>
      ) : (
        <a className="btn primary" href="/hq/approvals/">{need.kind === "design" ? "اتفرج على التصميم" : "راجعها وقرر"}</a>
      )}
    </div>
  );
}
