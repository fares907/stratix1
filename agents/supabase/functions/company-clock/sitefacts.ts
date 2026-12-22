// أرقام الموقع لحظة بلحظة: الحجوزات والطلبات والزوار والحسابات، كنص لكل موظف حسب صلاحيته.
// نفس الشكل اللي بيطلع من stratix_agents/sitedb.py. الموقع مابيبعتش تليفونات ولا إيميلات.
type Json = Record<string, unknown>;

const num = (v: unknown) => Number(v ?? 0) || 0;
const egp = (v: unknown) => `${Math.round(num(v)).toLocaleString("en-US")} جنيه`;
const obj = (v: unknown) => (v && typeof v === "object" ? v : {}) as Json;
const rows = (v: unknown) => (Array.isArray(v) ? v : []) as Json[];
const day = (ms: unknown) => (num(ms) ? new Date(num(ms) + 2 * 3600_000).toISOString().slice(0, 10) : "؟");
const text = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

const STAGE: Record<string, string> = { received: "استلام", design: "تصميم", development: "برمجة", review: "مراجعة", delivered: "اتسلّم" };
const STATUS: Record<string, string> = { new: "جديد", contacted: "اتكلمنا معاه", closed: "مقفول" };
const TOPIC: Record<string, string> = { new_site: "عايز موقع جديد", existing_issue: "مشكلة في موقع", other: "حاجة تانية" };
const TYPE: Record<string, string> = { company: "شركة", personal: "موقع شخصي", other: "مشروع خاص" };
const SOURCE: Record<string, string> = {
  google: "جوجل", search: "محركات بحث تانية", facebook: "فيسبوك", instagram: "إنستجرام", tiktok: "تيك توك", whatsapp: "واتساب",
  direct: "دخول مباشر", internal: "من جوه الموقع", other: "مواقع تانية",
};
const SECTION_TOOLS: Record<string, string> = { finance: "view_finance", bookings: "view_bookings", contacts: "view_contacts", stats: "view_stats" };

function traffic(t: Json): string {
  if (!Object.keys(t).length) return "عدد الزوار مش متاح دلوقتي.";
  const now = obj(t.today), week = obj(t.last7), before = obj(t.previous7);
  const sources = Object.entries(obj(t.bySource)).map(([k, v]) => `${SOURCE[k] ?? k} ${v}`).join("، ");
  return `زوار النهارده ${num(now.visitors)} (${num(now.views)} مشاهدة)، وآخر 7 أيام ${num(week.visitors)} زائر (${num(week.views)} مشاهدة)، والأسبوع اللي قبله ${num(before.visitors)}.` +
    (num(week.visitors) ? ` من الموبايل ${num(obj(t.byDevice).mobile)}. جايين من: ${sources}.` : " مفيش زوار متسجلين لسه.");
}

export function siteSections(data: Json): Record<string, string> {
  const month = obj(obj(data.ledger).thisMonth), year = obj(obj(data.ledger).thisYear), inv = obj(data.invoices);
  const book = obj(data.bookings), pay = obj(book.byPaymentStatus), status = obj(book.byStatus), contacts = obj(data.contacts);
  const recent = rows(data.recentBookings), asked = rows(data.recentContacts);
  const owed = recent.filter((b) => b.paymentStatus !== "paid" && num(b.amountDue));
  return {
    finance: `دفتر حسابات الشركة (من الموقع): الشهر ده دخل ${egp(month.income)}، مصاريف ${egp(month.expense)}، صافي ${egp(month.net)}. السنة دي: دخل ${egp(year.income)}، مصاريف ${egp(year.expense)}، صافي ${egp(year.net)}.\n` +
      `فواتير الاشتراكات السنة دي: ${egp(inv.egpThisYear)} و${num(inv.usdThisYear).toFixed(2)} دولار (${num(inv.total)} فاتورة في الإجمالي).\n` +
      `الحجوزات حسب الدفع: مدفوع ${num(pay.paid)}، مستني مراجعة تحويل ${num(pay.awaiting_review)}، لسه مادفعش ${num(pay.unpaid)}.` +
      (owed.length ? `\nفلوس لسه ماتحصّلتش (آخر الحجوزات): ${owed.slice(0, 10).map((b) => `${b.publicId} (${num(b.amountDue).toLocaleString("en-US")} ${b.currency ?? "EGP"})`).join("، ")}` : ""),
    bookings: `الحجوزات: إجمالي ${num(book.total)} — جديد ${num(status.new)}، اتكلمنا معاه ${num(status.contacted)}، مقفول ${num(status.closed)}.\n` +
      (recent.length
        ? "آخر الحجوزات:\n" + recent.slice(0, 12).map((b) => `- ${b.publicId} | ${text(b.name, 80)} | ${day(b.createdAt)} | ${STATUS[String(b.status)] ?? b.status} | المرحلة: ${STAGE[String(b.stage)] ?? b.stage} | ${text(b.details, 120)}`).join("\n")
        : "مفيش حجوزات لسه."),
    contacts: `طلبات التواصل: إجمالي ${num(contacts.total)} (جديد ${num(obj(contacts.byStatus).new)}).\n` +
      (asked.length
        ? "آخر الطلبات:\n" + asked.slice(0, 12).map((c) => `- ${day(c.createdAt)} | ${TOPIC[String(c.topic)] ?? c.topic} | ${STATUS[String(c.status)] ?? c.status} | ${text(c.note, 120)}`).join("\n")
        : "مفيش طلبات لسه."),
    stats: `${traffic(obj(data.traffic))} الإجمالي: حجوزات ${num(book.total)}، طلبات تواصل ${num(contacts.total)}.`,
  };
}

/** كل موظف بياخد الأقسام اللي عنده صلاحيتها بس */
export function factsByAgent(sections: Record<string, string>, agents: Iterable<{ id: string; tools?: string[] | null }>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of agents) {
    const tools = a.tools ?? [];
    const mine = Object.keys(SECTION_TOOLS).filter((s) => tools.includes(SECTION_TOOLS[s]) || tools.includes("read_all"));
    if (mine.length) out[a.id] = mine.map((s) => sections[s]).join("\n");
  }
  return out;
}

export interface Waiting { key: string; label: string; days: number; reply: string }
/** اللي مستني رد: حجز أو طلب تواصل حالته «جديد»، ومعاه رد جاهز بنفس الكلام اللي يتقال */
export function waitingCustomers(data: Json, now = Date.now()): Waiting[] {
  const days = (ms: unknown) => Math.max(0, Math.floor((now - num(ms)) / 86_400_000));
  return [
    ...rows(data.recentBookings).filter((b) => b.status === "new").map((b) => ({
      key: `booking:${b.publicId}`, days: days(b.createdAt), label: `حجز جديد من ${text(b.name, 80)} (${b.publicId})، النوع: ${TYPE[String(b.projectType)] ?? "موقع"}`,
      reply: `أهلاً ${text(b.name, 80).split(" ")[0]}، معاك فريق STRATIX. طلبك وصلنا (رقمه ${b.publicId}) وشكرًا لثقتك. نحب نعرف منك تفاصيل أكتر عن اللي محتاجه في الموقع، تحب نكلّمك إمتى؟`,
    })),
    ...rows(data.recentContacts).filter((c) => c.status === "new").map((c) => ({
      key: `contact:${c.createdAt}`, days: days(c.createdAt), label: `طلب تواصل جديد: ${TOPIC[String(c.topic)] ?? "استفسار"}${c.note ? ` («${text(c.note, 100)}»)` : ""}`,
      reply: "أهلاً، معاك فريق STRATIX. طلبك وصلنا من الموقع، تحب تحكيلنا أكتر عن اللي محتاجه؟",
    })),
  ];
}
