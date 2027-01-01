// المنطق الصافي بتاع الأدوات (من غير شبكة ولا قاعدة بيانات)، عشان يتختبر لوحده: npx vitest في الموقع.

// مدن الدلتا والقاهرة الكبرى حوالين بنها: كريم بياخد مدينة جديدة كل مرة بدل ما يعيد نفس الـ 17 مكان
export const CITIES: Record<string, [number, number]> = {
  "بنها": [30.4628, 31.1856], "طوخ": [30.3536, 31.2011], "قليوب": [30.1797, 31.2056], "شبرا الخيمة": [30.1286, 31.2422],
  "القناطر الخيرية": [30.1933, 31.1369], "الخانكة": [30.2103, 31.3681], "العبور": [30.2283, 31.4799], "كفر شكر": [30.5520, 31.2560],
  "قها": [30.2847, 31.2064], "شبين القناطر": [30.3117, 31.3217], "شبين الكوم": [30.5526, 31.0092], "قويسنا": [30.5647, 31.1589],
  "بركة السبع": [30.6300, 31.0800], "منوف": [30.4658, 30.9311], "الزقازيق": [30.5877, 31.5020], "منيا القمح": [30.5167, 31.3500],
  "بلبيس": [30.4167, 31.5667], "العاشر من رمضان": [30.2964, 31.7463], "طنطا": [30.7865, 31.0004], "المحلة الكبرى": [30.9706, 31.1669],
  "زفتى": [30.7142, 31.2442], "ميت غمر": [30.7167, 31.2589], "المنصورة": [31.0409, 31.3785], "دمنهور": [31.0341, 30.4682],
  "كفر الشيخ": [31.1107, 30.9388], "دمياط": [31.4165, 31.8133], "الإسماعيلية": [30.6043, 32.2723], "السويس": [29.9668, 32.5498],
  "بورسعيد": [31.2653, 32.3019], "مدينة نصر": [30.0561, 31.3300], "مصر الجديدة": [30.0911, 31.3225], "المعادي": [29.9602, 31.2569],
  "المهندسين": [30.0561, 31.2000], "الهرم": [29.9942, 31.1489], "السادس من أكتوبر": [29.9389, 30.9138], "الشيخ زايد": [30.0394, 30.9850],
  "التجمع الخامس": [30.0074, 31.4913], "حلوان": [29.8414, 31.3008], "سيدي جابر بالإسكندرية": [31.2186, 29.9422], "المنتزه بالإسكندرية": [31.2790, 30.0130],
};

/** مربع حوالين المدينة ومفتاح أو اتنين بس: الدايرة (around) والمفاتيح الكتير كانوا بيرجعوا 504 من سيرفرات الخريطة */
export function overpassQuery([lat, lon]: [number, number], keys = ["phone"], km = 9) {
  const dLat = km / 111, dLon = km / (111 * Math.cos((lat * Math.PI) / 180));
  const box = [lat - dLat, lon - dLon, lat + dLat, lon + dLon].map((n) => n.toFixed(3)).join(",");
  return `[out:json][timeout:30];(${keys.map((k) => `nwr["${k}"]["name"][!"website"](${box});`).join("")});out tags center 400;`;
}

/** رقم موبايل مصري (ينفع واتساب) بالشكل الدولي، أو null (أرضي، خط ساخن، رقم غلط) */
export function mobile(raw: unknown): string | null {
  for (const part of String(raw ?? "").split(/[;,/]| - /)) {
    const digits = part.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/\D/g, "").replace(/^(00)?20/, "").replace(/^0/, "");
    if (/^1[0125]\d{8}$/.test(digits)) return `+20${digits}`;
  }
  return null;
}

// الأنشطة اللي موقع ممكن يفرق معاها فعلًا، وكل واحد بأولويته (5 = الأعلى)
const VALUE: Record<string, number> = {
  clinic: 5, dentist: 5, doctors: 5, restaurant: 5, hotel: 5, guest_house: 5, apartment: 3, estate_agent: 5, lawyer: 4, travel_agency: 5, travel_agent: 5,
  company: 4, cafe: 4, fast_food: 3, veterinary: 4, gym: 4, fitness_centre: 4, sports_centre: 4, driving_school: 4, language_school: 4,
  training: 4, events_venue: 5, furniture: 4, jewelry: 4, car: 4, car_repair: 3, beauty: 4, hairdresser: 3, optician: 4, photo: 4,
  clothes: 3, shoes: 3, bakery: 3, pastry: 4, confectionery: 3, florist: 4, electronics: 3, computer: 3, mobile_phone: 2, pharmacy: 3,
  architect: 4, accountant: 4, insurance: 4, coworking: 4, kindergarten: 4, medical_supply: 4, interior_decoration: 4, laboratory: 5,
};

export interface Lead { osm_id: string; name: string; category: string; city: string; address: string | null; phone: string; email: string | null; social_url: string | null; lat: number | null; lon: number | null; status: string; priority: number; source: string; notes: string }

export function leadsFrom(elements: unknown, city: string): Lead[] {
  const out = new Map<string, Lead>();
  for (const el of (Array.isArray(elements) ? elements : []) as Array<{ type: string; id: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }>) {
    const t = el.tags ?? {};
    const name = (t.name ?? "").trim();
    const shop = t.shop, raw = t.amenity ?? t.tourism ?? t.leisure ?? t.office ?? t.healthcare ?? t.craft;
    const kind = shop ?? raw ?? "";
    const priority = VALUE[kind] ?? (shop || t.craft || t.office ? 2 : 0);
    if (!name || !priority || t.website || t["contact:website"] || t.url || t.brand || t["brand:wikidata"]) continue;
    const phone = mobile([t["contact:whatsapp"], t.mobile, t["contact:mobile"], t.phone, t["contact:phone"]].filter(Boolean).join(";"));
    if (!phone || out.has(phone)) continue; // من غير موبايل مانقدرش نكلمه، ونفس الرقم مرة واحدة
    const social = t["contact:facebook"] ?? t.facebook ?? t["contact:instagram"] ?? t.instagram ?? null;
    out.set(phone, {
      osm_id: `${el.type}/${el.id}`, name: name.slice(0, 200), category: shop ? `shop:${shop}` : kind, city,
      address: t["addr:street"] ?? t["addr:full"] ?? null, phone, email: t.email ?? t["contact:email"] ?? null, social_url: social,
      lat: el.lat ?? el.center?.lat ?? null, lon: el.lon ?? el.center?.lon ?? null, status: "qualified", priority,
      source: "openstreetmap", notes: "موبايل مصري سليم، ومش مسجّل له موقع على الخريطة.",
    });
  }
  return [...out.values()].sort((a, b) => b.priority - a.priority);
}

/** بيمسك الرسالة اللي فيها وعد أو رقم مش مسموح بيه. null = سليمة */
export function badMessage(body: string, leadName: string): string | null {
  const text = body.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
  if (text.length < 80 || text.length > 700) return "طولها مش مناسب";
  // أي كلمة مميزة من الاسم تكفي (من غير «دكتور» و«مطعم»)، والحروف الإنجليزي كبيرة أو صغيرة
  const parts = leadName.toLowerCase().split(/[\s\-–/|()،,.]+/).filter((w) => w.length > 2);
  const special = parts.filter((w) => !/^(dr|doctor|clinic|clinics|restaurant|cafe|دكتور|دكتوره|دكتورة|عيادة|عياده|عيادات|مطعم|مركز|كافيه|محل|شركة|مكتب|مستشفى)$/.test(w));
  const names = special.length ? special : parts.length ? parts : [leadName.toLowerCase()];
  if (!names.some((w) => text.toLowerCase().includes(w))) return "مش مكتوب فيها اسم المكان";
  if (/خصم|تخفيض|مجان|ضمان|أول مركز|نضمن/.test(text)) return "فيها وعد أو خصم مش مسموح بيه";
  if (/(خلال|في) \d+ (يوم|أيام|ساع)|أسبوع|بكر[ةه]/.test(text)) return "فيها ميعاد تسليم";
  const amounts = [...text.matchAll(/\d[\d,.]*/g)].map((m) => Number(m[0].replace(/[,.]/g, ""))).filter((n) => n >= 100);
  if (amounts.some((n) => n !== 2000 && !leadName.includes(String(n)))) return "فيها رقم غير السعر المسموح (2000)";
  if (/https?:|www\.|\[|\]|\{/.test(text)) return "فيها لينك أو فراغ محتاج يتملي";
  if (/[\u4e00-\u9fff\u0400-\u04ff]/.test(text)) return "فيها حروف لغة تانية";
  return null;
}

/**
 * الشغل اللي يتقال في الاجتماع. الفحص بيتقال آخر نتيجة ليه بس (مشكلة اتحلّت مابترجعش تتقال)،
 * والإنجازات (محلات، رسايل، تعديلات) كلها. السجل جاي الأحدث الأول.
 */
const ACHIEVEMENTS = new Set(["scan_city", "write_message", "make_design", "write_document", "places"]);
export function currentWork<T extends { agent_id: string; action: string; changed: boolean }>(log: T[], agentId: string, max = 4): T[] {
  const seen = new Set<string>();
  return log.filter((w) => {
    if (w.agent_id !== agentId) return false;
    const first = !seen.has(w.action);
    seen.add(w.action);
    return first || (w.changed && ACHIEVEMENTS.has(w.action));
  }).slice(0, max);
}

export interface PageFinding { key: string; severity: "warn" | "critical"; text: string }

/** صفحة «بنطوّر الموقع دلوقتي»: الموقع مقفول بزرار الصيانة، مش واقع (النص من server/maintenance.ts) */
export const inMaintenance = (status: number, html: string) => status === 503 && html.includes("بنطوّر الموقع دلوقتي");

/** مراجعة صفحة زي ما جوجل ومعاينة اللينكات بيشوفوها (من الـ HTML نفسه) */
export function auditHtml(html: string, path: string): PageFinding[] {
  const found: PageFinding[] = [];
  const add = (key: string, text: string, severity: PageFinding["severity"] = "warn") => found.push({ key: `${path}:${key}`, severity, text });
  const attr = (tag: string, name: string) => new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i").exec(tag)?.[1] ?? "";
  const meta = (name: string) => {
    const tag = [...html.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]).find((m) => attr(m, "name") === name || attr(m, "property") === name);
    return tag ? attr(tag, "content") : "";
  };
  const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1].trim() ?? "";
  const desc = meta("description");
  if (!title) add("title", "مفيش عنوان للصفحة", "critical");
  else if (title.length > 65) add("title-long", `عنوان الصفحة طويل (${title.length} حرف) وجوجل هيقصّه`);
  if (!desc) add("description", "مفيش وصف للصفحة يظهر في جوجل", "critical");
  else if (desc.length > 165) add("description-long", `وصف الصفحة طويل (${desc.length} حرف) وجوجل هيقصّه`);
  if (!meta("og:image")) add("og-image", "اللينك لما يتبعت على واتساب هيظهر من غير صورة");
  if (!/rel="canonical"/i.test(html)) add("canonical", "مفيش رابط أساسي (canonical) للصفحة");
  if (!/<html[^>]*lang=/i.test(html)) add("lang", "لغة الصفحة مش محددة");
  if (/maximum-scale=1|user-scalable=no/i.test(meta("viewport"))) add("zoom", "التكبير مقفول على الموبايل");
  if (!/application\/ld\+json/i.test(html)) add("schema", "مفيش بيانات منظّمة تعرّف جوجل بالشركة");
  const bare = [...html.matchAll(/<img\b[^>]*>/gi)].filter((m) => !/\balt=/i.test(m[0])).length;
  if (bare) add("alt", `${bare} صورة من غير وصف`);
  return found;
}

export const REQUIRED_HEADERS: Record<string, string> = {
  "strict-transport-security": "HSTS", "content-security-policy": "CSP", "x-content-type-options": "X-Content-Type-Options",
  "referrer-policy": "Referrer-Policy", "permissions-policy": "Permissions-Policy",
};

/** المكتبات ونسخها من pnpm-lock.yaml */
export function lockPackages(lock: string): Array<{ name: string; version: string }> {
  const out = new Map<string, { name: string; version: string }>();
  // pnpm بيكتب ملفين جوه بعض (واحد لـ pnpm نفسه)، يفصل بينهم «---»
  for (const doc of lock.split(/^---$/m)) {
    const body = /^packages:$([\s\S]*?)(?=^\S|(?![\s\S]))/m.exec(doc)?.[1] ?? "";
    for (const m of body.matchAll(/^ {2}'?(@?[^\s@']+)@([^\s:'(]+)'?:$/gm)) out.set(`${m[1]}@${m[2]}`, { name: m[1], version: m[2] });
  }
  return [...out.values()];
}

/** الحجوزات اللي لسه محدش كلّم صاحبها، من نص أرقام الموقع */
export function waitingBookings(facts: string, today: string): Array<{ id: string; name: string; date: string; days: number }> {
  return [...facts.matchAll(/^- (STRX-\w+) \| ([^|]+) \| (\d{4}-\d{2}-\d{2}) \| جديد \|/gm)].map((m) => ({
    id: m[1], name: m[2].trim(), date: m[3], days: Math.round((Date.parse(today) - Date.parse(m[3])) / 86_400_000),
  }));
}
