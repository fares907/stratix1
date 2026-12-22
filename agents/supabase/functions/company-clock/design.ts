// تصميمات أحمد: صفحة معروضة للفرجة بس. مفيش هنا أي طريق لكود الموقع، واللي يعجب صاحب الشركة بيتنفّذ بعدين بإيد مبرمج.

/** شكل STRATIX جاهز، عشان الموديل يركّز على ترتيب الصفحة وكلامها */
const CSS = `
:root{--ink:#06050f;--soft:#100e1f;--paper:#f4f3fb;--muted:#aaa7c4;--line:rgb(255 255 255/.12);--violet:#8b5cf6;--pink:#ec4fd8;--cyan:#5fd9f5;--gradient:linear-gradient(115deg,#8b5cf6,#ec4fd8 48%,#5fd9f5)}
*{box-sizing:border-box;margin:0}
body{background:radial-gradient(60rem 30rem at 50% -8rem,rgb(139 92 246/.32),transparent),var(--ink);color:var(--paper);font-family:"IBM Plex Sans Arabic","Segoe UI",Tahoma,system-ui,sans-serif;line-height:1.75;overflow-x:hidden}
section,header,footer,nav{padding:clamp(2.2rem,6vw,4.5rem) clamp(1.1rem,5vw,4rem);max-width:72rem;margin-inline:auto}
nav{padding-block:1.1rem;display:flex;justify-content:space-between;align-items:center;gap:1rem}
h1{font-size:clamp(2.1rem,7vw,4.2rem);line-height:1.2;font-weight:900}
h2{font-size:clamp(1.5rem,4.5vw,2.5rem);line-height:1.3;font-weight:800;margin-bottom:1.2rem}
h3{font-size:1.15rem;font-weight:700;margin-bottom:.35rem}
p,li{color:var(--muted)}ul,ol{padding-inline-start:1.2rem}img{max-width:100%}a{color:inherit;text-decoration:none}
nav .btn{min-height:2.6rem;padding:.4rem 1.1rem;font-size:.9rem}
.logo{font-weight:900;letter-spacing:.08em}
.grid+.grid,.split+.split{margin-top:1rem}
.hero{text-align:center;display:grid;justify-items:center;gap:1.1rem}
.lead{font-size:clamp(1rem,2.6vw,1.25rem);max-width:42rem}
.grad{background:var(--gradient);-webkit-background-clip:text;background-clip:text;color:transparent}
.eyebrow,.tag{display:inline-block;border:1px solid var(--line);border-radius:99px;padding:.2rem .9rem;font-size:.85rem;color:var(--cyan)}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:3rem;padding:.6rem 1.6rem;border-radius:99px;font-weight:700;color:#fff;background:var(--gradient)}
.btn.ghost{background:rgb(255 255 255/.05);border:1px solid var(--line)}
.row{display:flex;flex-wrap:wrap;gap:.8rem;align-items:center;justify-content:center}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr));gap:1rem}
.split{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,20rem),1fr));gap:2rem;align-items:center}
.card{background:rgb(255 255 255/.045);border:1px solid var(--line);border-radius:1.2rem;padding:1.4rem}
.card.featured{border-color:var(--violet);box-shadow:0 1.2rem 4rem -1.5rem rgb(139 92 246/.8)}
.icon{font-size:1.7rem;display:block;margin-bottom:.5rem}
.price{font-size:2rem;font-weight:900;color:var(--paper)}
.step{border-inline-start:2px solid var(--violet);padding-inline-start:1rem}
.frame{aspect-ratio:16/10;border-radius:1.2rem;border:1px solid var(--line);background:linear-gradient(135deg,rgb(139 92 246/.35),rgb(95 217 245/.15));display:grid;place-items:center;color:var(--muted);text-align:center;padding:1rem}
footer{border-top:1px solid var(--line);text-align:center;font-size:.9rem}
`;

export const CLASSES = "nav, .logo, .hero, .lead, .grad (كلمة ملوّنة جوه العنوان), .eyebrow, .tag, .btn, .btn.ghost, .row, .grid, .split (عمودين), .card, .card.featured, .icon (إيموجي), .price, .step, .frame (مكان صورة أو فيديو، وجوّاه وصفها), footer";

/** بيسيب HTML بس. الـ CSS بتاع الموديل بيتشال لأنه كان بيكتب فوق شكل STRATIX ويبوّظه. الحماية الأساسية هي إن العرض جوه iframe مقفول (sandbox)، ودي طبقة زيادة */
export function cleanDesign(html: unknown): string {
  return String(html ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|iframe|object|svg|math|template|noscript)\b[\s\S]*?(<\/\1\s*>|$)/gi, "")
    .replace(/<\/?(script|iframe|object|embed|link|meta|base|form|input|textarea|select|html|head|body|title|!doctype)\b[^>]*>/gi, "")
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(href|src|srcset|action|poster)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\sstyle\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .trim().slice(0, 14_000);
}

/** null = صالح للعرض */
export function badDesign(html: string): string | null {
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
  if (text.length < 250) return "التصميم ناقص: محتاج أقسام كاملة بكلامها";
  if (!/<h1\b/i.test(html)) return "مفيش عنوان رئيسي h1";
  if (!/class\s*=/.test(html)) return "مش مستخدم كلاسات الشكل الجاهزة";
  if ((html.match(/<(section|header)\b/gi) ?? []).length < 2) return "محتاج قسمين على الأقل، كل واحد جوه section أو header";
  if (/lorem ipsum/i.test(text)) return "فيه كلام مالوش معنى";
  if (/\d+\s*[%٪]|\+\s*\d{2,}|\d{2,}\s*\+|\d+\s*(عميل|عملاء|مشروع|مشاريع|سنة|سنين|سنوات)/.test(text)) return "فيه إحصائية متألفة عن الشركة (عدد عملاء أو نسبة)";
  if (/آراء (ال)?عملا|قالوا عن|شهادات (ال)?عملا/.test(text)) return "فيه آراء عملاء متألفة";
  const prices = [...text.matchAll(/(\d[\d,]*)\s*(جنيه|ج\.م|EGP)/gi)].map((m) => Number(m[1].replace(/,/g, "")));
  if (prices.some((p) => p < 2000 || p > 3000)) return "فيه سعر برّه أسعارنا (من 2000 لـ 3000 جنيه)";
  return null;
}

export const designPage = (body: string) =>
  `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${CSS}</style></head><body>${body}</body></html>`;
