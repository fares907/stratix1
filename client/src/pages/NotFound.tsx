import { ArrowUpLeft } from "lucide-react";
import { Link } from "wouter";

export default function NotFound() {
  return (
    <main
      dir="rtl"
      className="grid min-h-dvh place-items-center px-6 text-center"
      style={{ background: "radial-gradient(60rem 30rem at 50% -10%, rgb(139 92 246 / 0.28), transparent), var(--ink, #06050f)" }}
    >
      <div className="max-w-md">
        <p className="bg-clip-text font-display text-8xl font-black text-transparent" style={{ backgroundImage: "var(--gradient)" }}>
          404
        </p>
        <h1 className="mt-4 text-2xl font-bold text-white">الصفحة دي مش موجودة</h1>
        <p className="mt-3 leading-relaxed text-white/75">ممكن تكون اتنقلت أو اتمسحت، أو الرابط فيه حرف ناقص.</p>
        <p className="mt-2 text-sm text-white/60" dir="ltr" lang="en">This page doesn't exist. It may have been moved or deleted.</p>
        <Link
          href="/"
          className="mt-8 inline-flex min-h-12 items-center gap-2 rounded-full px-7 font-bold text-white"
          style={{ background: "var(--gradient)" }}
        >
          ارجع للرئيسية
          <ArrowUpLeft className="size-4" aria-hidden />
        </Link>
      </div>
    </main>
  );
}
