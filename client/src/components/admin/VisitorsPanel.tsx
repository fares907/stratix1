import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { trpc } from "@/lib/trpc";
import { Bar, BarChart, CartesianGrid, XAxis } from "recharts";

const COPY = {
  ar: {
    today: "زوار النهارده", week: "زوار آخر 7 أيام", views: "صفحات اتفتحت في الأسبوع", before: "الأسبوع اللي قبله", daily: "الزوار كل يوم (آخر 14 يوم)",
    visitors: "زوار", source: "جم منين", device: "الجهاز", page: "الصفحات (عدد الفتح)", none: "لسه مفيش زيارات متسجلة. العدّاد بيبدأ من أول ما النسخة دي تتنشر.",
    error: "ماقدرتش أجيب الأرقام دلوقتي.", loading: "جاري التحميل…", day: "اليوم",
    names: { direct: "دخول مباشر", internal: "من جوه الموقع", google: "جوجل", search: "محركات بحث تانية", facebook: "فيسبوك", instagram: "إنستجرام", tiktok: "تيك توك", whatsapp: "واتساب", other: "مواقع تانية", mobile: "موبايل", desktop: "كمبيوتر", home: "الرئيسية", "home-en": "الرئيسية بالإنجليزي", pay: "الدفع", track: "تتبّع الطلب" },
  },
  en: {
    today: "Visitors today", week: "Visitors, last 7 days", views: "Page views this week", before: "Previous week", daily: "Visitors per day (last 14 days)",
    visitors: "Visitors", source: "Where from", device: "Device", page: "Pages (views)", none: "No visits recorded yet. Counting starts when this version goes live.",
    error: "Couldn't load the numbers right now.", loading: "Loading…", day: "Day",
    names: { direct: "Direct", internal: "Within the site", google: "Google", search: "Other search", facebook: "Facebook", instagram: "Instagram", tiktok: "TikTok", whatsapp: "WhatsApp", other: "Other sites", mobile: "Mobile", desktop: "Desktop", home: "Home", "home-en": "Home (English)", pay: "Payment", track: "Track order" },
  },
};

export default function VisitorsPanel({ lang }: { lang: "ar" | "en" }) {
  const c = COPY[lang];
  const query = trpc.adminSite.traffic.useQuery(undefined, { refetchInterval: 60_000 });
  const locale = lang === "ar" ? "ar-EG" : "en-GB";
  const n = (value: number) => value.toLocaleString(locale);
  const dayLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString(locale, { day: "numeric", month: "short" });

  if (query.isLoading) return <p className="text-muted-foreground">{c.loading}</p>;
  if (!query.data) return <p role="alert" className="text-muted-foreground">{c.error}</p>;
  const { today, last7, previous7, daily, bySource, byDevice, byPage } = query.data;

  const tiles = [
    { label: c.today, value: today.visitors },
    { label: c.week, value: last7.visitors, sub: `${c.before}: ${n(previous7.visitors)}` },
    { label: c.views, value: last7.views, sub: `${c.before}: ${n(previous7.views)}` },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
        {tiles.map((tile, i) => (
          <Card key={tile.label} className={`py-0 ${i === 0 ? "col-span-2 lg:col-span-1" : ""}`}>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">{tile.label}</p>
              <p className="text-2xl font-semibold font-display">{n(tile.value)}</p>
              {tile.sub && <p className="text-xs text-muted-foreground">{tile.sub}</p>}
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">{c.daily}</CardTitle></CardHeader>
        <CardContent>
          {daily.every(d => d.visitors === 0) ? (
            <p className="py-8 text-center text-sm text-muted-foreground">{c.none}</p>
          ) : (
            <>
              <ChartContainer config={{ visitors: { label: c.visitors, color: "var(--primary)" } }} className="h-48 w-full">
                <BarChart data={daily.map(d => ({ ...d, label: dayLabel(d.day) }))} accessibilityLayer>
                  <CartesianGrid vertical={false} strokeOpacity={0.4} />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={24} reversed={lang === "ar"} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Bar dataKey="visitors" fill="var(--color-visitors)" radius={[4, 4, 0, 0]} maxBarSize={28} />
                </BarChart>
              </ChartContainer>
              <table className="sr-only">
                <thead><tr><th>{c.day}</th><th>{c.visitors}</th></tr></thead>
                <tbody>{daily.map(d => <tr key={d.day}><td>{dayLabel(d.day)}</td><td>{n(d.visitors)}</td></tr>)}</tbody>
              </table>
            </>
          )}
        </CardContent>
      </Card>

      <div className="grid md:grid-cols-3 gap-3">
        {([[c.source, bySource], [c.device, byDevice], [c.page, byPage]] as Array<[string, Record<string, number>]>).map(([title, group]) => {
          const rows = Object.entries(group);
          const max = Math.max(1, ...rows.map(([, value]) => value));
          return (
            <Card key={title}>
              <CardHeader className="pb-2"><CardTitle className="text-sm">{title}</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                {!rows.length && <p className="text-sm text-muted-foreground">—</p>}
                {rows.map(([key, value]) => (
                  <div key={key}>
                    <div className="flex justify-between gap-2 text-sm">
                      <span>{c.names[key as keyof typeof c.names] ?? key}</span>
                      <span className="tabular-nums">{n(value)}</span>
                    </div>
                    <div className="mt-1 h-1.5 rounded bg-muted">
                      <div className="h-full rounded bg-primary" style={{ width: `${(value / max) * 100}%` }} />
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
