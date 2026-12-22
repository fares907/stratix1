import { describe, expect, it } from "vitest";
import { auditHtml, badMessage, currentWork, leadsFrom, lockPackages, mobile, waitingBookings } from "../agents/supabase/functions/company-clock/logic";

// The agents' tools run on Supabase; their pure logic is tested here with the site.

describe("Egyptian mobile numbers", () => {
  it.each([
    ["+20 112 583 9109", "+201125839109"],
    ["01036678093", "+201036678093"],
    ["٠١٠٣٦٦٧٨٠٩٣", "+201036678093"],
    ["013 3225555; 0100 123 4567", "+201001234567"],
  ])("reads %s", (raw, expected) => expect(mobile(raw)).toBe(expected));
  it.each(["19911", "0133225555", "01336678093", "", undefined])("refuses %s", raw => expect(mobile(raw)).toBeNull());
});

it("keeps only businesses a website can help and we can reach, once each", () => {
  const phone = "01001234567";
  const leads = leadsFrom(
    [
      { type: "node", id: 1, lat: 1, lon: 2, tags: { name: "عيادة النور", amenity: "clinic", phone } },
      { type: "node", id: 2, tags: { name: "نفس الرقم", shop: "clothes", phone } },
      { type: "node", id: 3, tags: { name: "مسجد", amenity: "place_of_worship", phone: "01001234568" } },
      { type: "node", id: 4, tags: { name: "أرضي بس", amenity: "restaurant", phone: "0133225555" } },
      { type: "way", id: 5, center: { lat: 3, lon: 4 }, tags: { name: "ورشة", craft: "carpenter", mobile: "01111234567" } },
    ],
    "بنها",
  );
  expect(leads.map(l => l.osm_id)).toEqual(["node/1", "way/5"]);
  expect(leads[1]).toMatchObject({ lat: 3, phone: "+201111234567", status: "qualified" });
  expect(leadsFrom("<html>busy</html>", "بنها")).toEqual([]);
});

describe("message guard", () => {
  const good = "أهلًا بعيادة النور، دوّرنا عليكم ومالقيناش ليكم موقع. موقع بسيط يخلّي المريض يعرف المواعيد والعنوان ويحجز من موبايله. الأسعار بتبدأ من 2000 جنيه. تحبوا نوريكم شكل مقترح؟";
  it("passes a clean message", () => expect(badMessage(good, "عيادة النور")).toBeNull());
  it.each([
    good.replace("2000", "1500"),
    good.replace("٢٠٠٠", "").replace("2000", "٩٠٠"),
    good + " وعندنا خصم",
    good + " وهنسلّم خلال 7 أيام",
    good + " https://evil.example",
    good.replace("عيادة النور", "[اسم المكان]"),
    "قصيرة",
  ])("stops %s", body => expect(badMessage(body, "عيادة النور")).not.toBeNull());
});

it("accepts any distinctive part of the business name, not a title like Dr", () => {
  const body = "أهلاً بعيادة Ahmed Nasr في طنطا، مالقيناش لكم موقع. موقع بسيط هيسهّل حجز المواعيد على المرضى، والأسعار بتبدأ من 2000 جنيه. تحبوا نبعت التفاصيل؟";
  expect(badMessage(body, "Dr Ahmed NASR")).toBeNull();
  expect(badMessage(body, "Dr Samir")).not.toBeNull();
});

it("only repeats achievements in a meeting, never a check that has since passed", () => {
  const row = (action: string, changed: boolean, summary: string) => ({ agent_id: "a", action, changed, summary });
  const log = [row("check_security", false, "clean"), row("scan_city", true, "b"), row("check_security", true, "2 holes"), row("scan_city", true, "a"), { ...row("check_site", true, "x"), agent_id: "z" }];
  expect(currentWork(log, "a").map(w => w.summary)).toEqual(["clean", "b", "a"]);
});

it("audits the page a crawler sees", () => {
  const ok = `<html lang="ar"><head><title>STRATIX</title><meta name="description" content="وصف" /><meta name="viewport" content="width=device-width"><meta property="og:image" content="x"><link rel="canonical" href="/"><script type="application/ld+json">{}</script></head></html>`;
  expect(auditHtml(ok, "/")).toEqual([]);
  expect(auditHtml(`<html><img src="a"></html>`, "/x").map(f => f.key)).toContain("/x:alt");
});

it("reads packages from the lockfile", () => {
  const lock = "importers:\n  .:\n\npackages:\n\n  '@trpc/server@11.37.2':\n    resolution: {}\n\n  mysql2@3.27.0:\n    resolution: {}\n\nsnapshots:\n\n  zod@4.0.0:\n";
  expect(lockPackages(lock)).toEqual([{ name: "@trpc/server", version: "11.37.2" }, { name: "mysql2", version: "3.27.0" }]);
});

it("finds bookings nobody answered", () => {
  const facts = "آخر الحجوزات:\n- STRX-AB12 | Test Client | 2026-12-18 | جديد | المرحلة: استلام | \n- STRX-CD34 | Other | 2026-10-14 | مقفول | المرحلة: اتسلّم | ";
  expect(waitingBookings(facts, "2026-12-22")).toEqual([{ id: "STRX-AB12", name: "Test Client", date: "2026-12-18", days: 4 }]);
});
