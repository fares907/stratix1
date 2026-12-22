import { useLanguage } from "@/contexts/LanguageContext";
import { CalendarPlus, LayoutGrid, MessageCircle, MessageSquareText, PackageSearch } from "lucide-react";

// Phones only (hidden by CSS above 760px): the actions a visitor needs, always
// under the thumb. It replaces the two floating buttons, which covered the text
// behind them, and gives phones the section links the header has no room for.
const WHATSAPP_NUMBER = "201125839109";
export const OPEN_CHAT_EVENT = "stratix:open-chat";

const copy = {
  ar: { aria: "روابط سريعة", services: "الخدمات", track: "طلبي", book: "احجز", ask: "اسألنا", whatsapp: "واتساب", message: "أهلاً STRATIX، عايز أعرف تفاصيل عن خدمة تصميم المواقع." },
  en: { aria: "Quick links", services: "Services", track: "My order", book: "Book", ask: "Ask us", whatsapp: "WhatsApp", message: "Hello STRATIX, I'd like to know more about your website design service." },
};

export default function MobileDock() {
  const { language, t } = useLanguage();
  const c = copy[language];
  return (
    <nav className="mobile-dock" aria-label={c.aria} dir={t.dir}>
      <a href="#services">
        <LayoutGrid aria-hidden="true" />
        <span>{c.services}</span>
      </a>
      <a href="/track">
        <PackageSearch aria-hidden="true" />
        <span>{c.track}</span>
      </a>
      <a className="dock-main" href="#booking">
        <CalendarPlus aria-hidden="true" />
        <span>{c.book}</span>
      </a>
      <button type="button" aria-controls="stratix-chat-panel" onClick={() => window.dispatchEvent(new Event(OPEN_CHAT_EVENT))}>
        <MessageSquareText aria-hidden="true" />
        <span>{c.ask}</span>
      </button>
      <a href={`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(c.message)}`} target="_blank" rel="noreferrer">
        <MessageCircle aria-hidden="true" />
        <span>{c.whatsapp}</span>
      </a>
    </nav>
  );
}
