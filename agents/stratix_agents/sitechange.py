"""أحمد بيعدّل الموقع بجد: مهمة site_change ← تعديل في الكود ← اختبارات ← Pull Request.

الشغل متقسم على 3 خطوات منفصلة في agents.yml عشان محدش منهم يبقى معاه كل حاجة:

1. propose  (معاها الموديل، ومش معاها كتابة على الريبو): بتاخد أول مهمة وتطلّع change.json
   فيه تعديلات «دوّر على كذا وحط كذا» في ملفات مسموح بيها بس.
2. apply    (من غير أي مفاتيح): بتطبّق التعديل وتشغّل فحص الأنواع والاختبارات والـ build.
3. publish  (معاها كتابة على الريبو، ومابتشغّلش أي كود من الموقع): بتفتح الـ Pull Request.

النشر نفسه (الـ merge) بيفضل قرار رئيس مجلس الإدارة.
"""

from __future__ import annotations

import difflib
import json
import os
import re
import subprocess
from datetime import datetime, timezone
from pathlib import Path

from .agent import _extract_json
from .router import AllModelsUnavailable
from .runtime import Company

ROOT = Path(__file__).resolve().parents[2]
BRANCH = "agents/site-"
CSS = "client/src/index.css"
# صفحات الدفع والأدمن والسيرفر والإعدادات برّا القايمة عن قصد
FILES = {
    "client/src/pages/Home.tsx": "الصفحة الرئيسية (كل الأقسام)",
    "client/src/pages/Track.tsx": "صفحة تتبّع الطلب",
    "client/src/pages/NotFound.tsx": "صفحة 404",
    "client/src/lib/translations.ts": "كل نصوص الصفحة الرئيسية بالعربي والإنجليزي",
    "client/src/components/MobileDock.tsx": "الشريط اللي تحت على الموبايل",
    "client/src/components/SplashScreen.tsx": "شاشة البداية",
    CSS: "كل تنسيقات الموقع (الألوان والمسافات والأحجام)",
}
MAX_EDITS, MAX_CHARS, WINDOW = 8, 6000, 10_000
SMALL = 4500  # ملف أصغر من كده ينفع يتكتب من جديد كله (content) بدل دوّر واستبدل
# حاجات مالهاش مكان في تعديل شكل أو كلام، مهما كان الطلب
_BANNED = re.compile(
    r"<script|<iframe|dangerouslySetInnerHTML|\beval\b|new Function|\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|"
    r"document\.|localStorage|sessionStorage|process\.env|import\.meta|javascript:|@import|expression\(|\bimport\s*\(|\brequire\s*\(", re.I)
# الأرقام واللينكات والإيميلات مابتتغيّرش من هنا: غلطة فيها بتودّي العميل لحد تاني
_CONTACT = re.compile(r"https?://[^\s\"'`)]+|//[\w-]+\.[a-z]{2,}[^\s\"'`)]*|[\w.+-]+@[\w-]+\.[\w.]+|\+?\d[\d ]{8,}\d|wa\.me[^\s\"'`)]*", re.I)


# الموقع غامق: الخلفيات الفاتحة والأزرق الجاهز ورمادي Tailwind الغامق بيطلّعوا كلام مش مقروء أو شكل غريب
_OFF_BRAND = re.compile(r"\bbg-white(?:/[3-9]\d)?(?![\w/])|\b(?:bg|from|to|via)-(?:slate|gray|zinc|red|blue)-(?:50|100|200)\b|\btext-(?:slate|gray|zinc)-[5-9]00\b|\bbg-blue-\d+")


class BadChange(ValueError):
    pass


def validate(change: dict, root: Path = ROOT) -> dict[str, str]:
    """بيتأكد إن التعديل في الحدود، ويرجّع الملفات بعد التعديل (من غير ما يكتبها)."""
    edits = change.get("edits")
    if not isinstance(edits, list) or not 0 < len(edits) <= MAX_EDITS:
        raise BadChange(f"لازم من 1 لـ {MAX_EDITS} تعديلات")
    files: dict[str, str] = {}
    size = 0
    for e in edits:
        path, find, replace = (e.get(k) if isinstance(e, dict) else None for k in ("file", "find", "replace"))
        if path not in FILES:
            raise BadChange(f"الملف {path} مش مسموح بتعديله")
        text = files.get(path) or (root / path).read_text(encoding="utf-8")
        whole = e.get("content")
        if isinstance(whole, str) and whole.strip():
            if len(text) > SMALL:
                raise BadChange(f"{path} كبير، عدّله بـ find و replace مش content")
            find, replace = text, whole.rstrip("\n") + "\n"
        if not isinstance(find, str) or not isinstance(replace, str):
            raise BadChange("كل تعديل لازم فيه find و replace")
        size += len(replace) + (0 if find == text else len(find))
        added = _BANNED.search(replace)
        if added and added.group(0) not in find:
            raise BadChange(f"مش مسموح بـ {added.group(0)}")
        if sorted(_CONTACT.findall(find)) != sorted(_CONTACT.findall(replace)):
            raise BadChange("مش مسموح بتغيير رقم أو لينك أو إيميل")
        if not find:
            if path != CSS:
                raise BadChange("find فاضي مسموح بس لإضافة CSS في آخر index.css")
            files[path] = text.rstrip("\n") + "\n\n" + replace.strip("\n") + "\n"
            continue
        if find not in text:  # نفس النص بمسافات أو سطور مختلفة
            loose = re.findall(r"\s*".join(map(re.escape, re.findall(r"\w+|[^\w\s]", find))), text) if len(find) < 1500 else []
            find = loose[0] if len(loose) == 1 else find
        if text.count(find) != 1:
            raise BadChange(f"النص ده موجود {text.count(find)} مرة في {path}، ولازم مرة واحدة: {find[:80]!r}")
        files[path] = text.replace(find, replace, 1)
    if size > MAX_CHARS:
        raise BadChange("التعديل كبير زيادة، قسّمه")
    if all((root / p).read_text(encoding="utf-8") == t for p, t in files.items()):
        raise BadChange("التعديل مابيغيّرش حاجة")
    return files


def excerpt(text: str, terms: list[str], limit: int) -> str:
    """الملف كله لو صغير، أو الأجزاء اللي حوالين كلمات البحث."""
    if len(text) <= limit:
        return text
    lines = text.split("\n")
    keep: set[int] = set()
    for term in [t for t in terms if len(t) > 2]:
        for hit in [i for i, l in enumerate(lines) if term.lower() in l.lower()][:4]:
            keep.update(range(max(0, hit - 12), min(len(lines), hit + 22)))
    out, last = [], -1
    for i in sorted(keep):
        if i != last + 1:
            out.append("…")
        out.append(lines[i])
        last = i
        if sum(map(len, out)) > limit:
            break
    return "\n".join(out) or "\n".join(lines[:80])


def _ask(company: Company, system: str, user: str, agent: str = "developer") -> dict:
    row = company.store.select("agents", id=agent)[0]
    done = company.router.complete(
        agent, [{"role": "system", "content": system}, {"role": "user", "content": user}],
        chain=["groq:big", row.get("primary_model") or "groq:big", row.get("fallback_model") or "groq:big"], temperature=0.2, json_mode=True, max_tokens=4000)
    try:
        return _extract_json(done.text)
    except ValueError:
        return {}


def draft(company: Company, request: str, root: Path = ROOT) -> dict:
    listing = "\n".join(f"- {p} ({(root / p).stat().st_size} حرف): {d}" for p, d in FILES.items())
    system = ("انت أحمد، مطوّر موقع STRATIX (React + TypeScript + CSS عادي). الموقع عربي RTL وإنجليزي LTR، غامق، بتدرّج بنفسجي ← وردي ← سماوي"
              " (var(--gradient))، وأغلب الزوار على الموبايل. رد بـ JSON بس.")
    where = _ask(company, system, f"الطلب: {request}\n\nالملفات:\n{listing}\n\nأنهي ملفات (2 بالكتير) محتاجة تتعدّل، وإيه الكلمات أو أسماء الـ classes اللي ندوّر عليها فيها؟"
                 '\n{"files": ["..."], "search": ["...", "..."], "impossible": "لو الطلب مش ممكن من الملفات دي: السبب، غير كده فاضي"}')
    files = [f for f in where.get("files") or [] if f in FILES][:2]
    if not files:
        raise BadChange(str(where.get("impossible") or "الطلب محتاج ملفات برّا المسموح بيها")[:300])
    terms = [str(t) for t in where.get("search") or []][:8]
    source = "\n\n".join(f"=== {f}\n{excerpt((root / f).read_text(encoding='utf-8'), terms, WINDOW // len(files))}" for f in files)
    if len(files) == 1 and len((root / files[0]).read_text(encoding="utf-8")) <= SMALL:
        rule = ("اكتب الملف الجديد كله من أوله لآخره (imports و export default زي ما هم)، بأصغر تغيير يحقق الطلب بالظبط. لازم يبان كويس على الموبايل والكمبيوتر.\n"
                "Tailwind و style متاحين. ماتستخدمش var أو مكتبة مش موجودة. ممنوع تغيّر أرقام أو لينكات أو إيميلات.\n"
                '{"title": "عنوان قصير بالعربي", "summary": "اتغيّر إيه وليه في جملتين", "content": "الملف كله"}')
        return _attempts(company, system, f"الطلب: {request}\n\n{source}\n\n{rule}", request, root, files[0])
    ask = (f"الطلب: {request}\n\n{source}\n\nاعمل أصغر تعديل يحقق الطلب بالظبط ويبان كويس على الموبايل والكمبيوتر، بالعربي والإنجليزي.\n"
           "كل تعديل: find نص منسوخ حرفيًا من فوق وموجود مرة واحدة بس، و replace البديل. لإضافة CSS جديد: file=client/src/index.css و find فاضي.\n"
           "صفحات tsx بتستخدم Tailwind و style. ماتستخدمش var مش موجودة.\n"
           "ممنوع تغيّر أرقام أو لينكات أو إيميلات، أو تضيف مكتبات أو سكريبتات. لو غيّرت نص عربي غيّر مقابله الإنجليزي.\n"
           '{"title": "عنوان قصير بالعربي", "summary": "اتغيّر إيه وليه في جملتين", "edits": [{"file": "", "find": "", "replace": ""}]}')
    return _attempts(company, system, ask, request, root)


def _review(company: Company, request: str, before: dict[str, str], after: dict[str, str]) -> str:
    """رنا بتراجع التعديل زي ما العميل هيشوفه: الاختبارات مابتمسكش كلام أبيض على خلفية بيضا."""
    diff = "\n\n".join(f"=== {name}\n" + "\n".join(difflib.unified_diff(before[name].splitlines(), text.splitlines(), lineterm="", n=6)) for name, text in after.items())
    out = _ask(company, "انتي رنا، مراجعة الكود في STRATIX. موقعنا غامق. بتتخيلي الصفحة بعد التعديل وبتدوّري على عيوب حقيقية بس. رد بـ JSON بس.",
               f"المطلوب: {request}\n\nالتعديل:\n{diff[:12_000]}\n\n"
               "افحصي بالترتيب: (1) كل نقطة في المطلوب اتعملت؟ (2) لون كل نص مقروء على الخلفية اللي وراه على طول (الكارت مش الصفحة)؟ كلام فاتح على كارت أبيض عيب. "
               "(3) تدرّج على نص محتاج background-clip: text و color: transparent. (4) فيه ألوان قديمة مش شبه الهوية؟ (5) RTL: الهوامش ms/me مش ml/mr. (6) مقاس 320px.\n"
               '{"ok": true أو false, "problems": ["عيب محدد وإزاي يتصلّح"]}', agent="reviewer")
    return "" if out.get("ok") is True else "، ".join(str(p) for p in out.get("problems") or [])[:900]


def _attempts(company: Company, system: str, ask: str, request: str, root: Path, whole: str | None = None) -> dict:
    problem, problems, best = "", [], None
    for _ in range(4):
        change = _ask(company, system, ask + (f"\n\nالمحاولة اللي فاتت اترفضت: {problem}" if problem else ""))
        if whole and change:
            change["edits"] = [{"file": whole, "content": change.get("content")}]
        try:
            after = validate(change, root)
            best = {"title": str(change.get("title") or request)[:120], "summary": str(change.get("summary") or "")[:1500], "edits": change["edits"]}
            off = sorted({m for n, text in after.items() if n.endswith(".tsx") for m in _OFF_BRAND.findall(text)
                          if whole or m not in (root / n).read_text(encoding="utf-8")})
            problem = (f"ألوان مش بتاعة الموقع الغامق: {'، '.join(off)}. بدّلها كلها: الكروت bg-white/5، والنص text-white أو text-white/75، والزرار style={{{{background: \"var(--gradient)\"}}}}"
                       if off else "") or _review(company, request, {n: (root / n).read_text(encoding="utf-8") for n in after}, after)
            if not problem:
                return best
            problem += "\nالنسخة اللي اترفضت:\n" + json.dumps(change["edits"], ensure_ascii=False)[:5000]
            best["summary"] += f"\n\nملاحظات المراجعة اللي لسه محتاجة عينك: {problem.split(chr(10))[0]}"
        except BadChange as exc:
            problem = str(exc) if change else "الرد ماكانش JSON كامل، اختصر"
            problems.append(problem)
    if best:  # سليم تقنيًا بس المراجعة عندها ملاحظات: بيتعرض ومعاه الملاحظات
        return best
    raise BadChange(" ثم ".join(dict.fromkeys(problems)))


def _log(company: Company, task: dict, ok: bool, summary: str, evidence: dict) -> None:
    company.store.insert("work_log", {"agent_id": "developer", "action": "site_change", "ok": ok, "changed": ok,
                                      "summary": summary[:1200], "evidence": evidence, "task_id": task["id"]})


def _need(company: Company, key: str, summary: str, details: str = "") -> None:
    if not any((a.get("payload") or {}).get("key") == key for a in company.store.select("approvals", status="pending")):
        company.store.insert("approvals", {"agent_id": "developer", "kind": "need", "summary": summary[:300],
                                           "payload": {"key": key, "details": details}, "reasons": []})


def propose(company: Company, gh, out: Path, root: Path = ROOT) -> str:
    dev = company.agent("developer")
    if dev is None:
        return "أحمد موقوف"
    dev.ensure_can_work()
    dev.require("open_pull_request")
    if gh and any(p["head"]["ref"].startswith(BRANCH) for p in gh.open_pulls()):
        return "فيه تعديل سابق لسه مستني قرار رئيس مجلس الإدارة"
    if any(str((a.get("payload") or {}).get("key", "")).startswith(f"merge:{BRANCH}") for a in company.store.select("approvals", status="pending")):
        return "فيه تعديل جاهز مستني رئيس مجلس الإدارة ينشره"
    tasks = [t for t in company.store.select("tasks", action="site_change") if t.get("status") in ("todo", "doing")]
    tasks.sort(key=lambda t: (t.get("source") != "chairman", t["id"]))
    if not tasks:
        return "مفيش تعديل مطلوب"
    task = tasks[0]
    request = str((task.get("args") or {}).get("request") or task["title"])[:1200]
    company.store.update("tasks", {"status": "doing"}, id=task["id"])
    try:
        change = draft(company, request, root)
    except AllModelsUnavailable:
        company.store.update("tasks", {"status": "todo"}, id=task["id"])
        return "الموديلات مشغولة، هيتجرّب في التشغيل الجاي"
    except BadChange as exc:
        blocked(company, task, f"ماعرفتش أعمل التعديل بأمان: {exc}")
        return f"وقفت: {exc}"
    out.write_text(json.dumps({"task_id": task["id"], "request": request, **change}, ensure_ascii=False), encoding="utf-8")
    return f"جهّزت: {change['title']}"


def blocked(company: Company, task: dict, why: str) -> None:
    company.store.update("tasks", {"status": "blocked", "result": why[:2000]}, id=task["id"])
    _log(company, task, False, f"«{str(task.get('title'))[:120]}»: {why}", {})
    _need(company, f"task:{task['id']}", f"تعديل الموقع «{str(task.get('title'))[:120]}» واقف: {why}")


def apply(path: Path, root: Path = ROOT) -> list[str]:
    files = validate(json.loads(path.read_text(encoding="utf-8")), root)
    for name, text in files.items():
        (root / name).write_text(text, encoding="utf-8")
    return list(files)


def publish(company: Company, gh, path: Path, verified: bool, run_url: str, root: Path = ROOT) -> str:
    change = json.loads(path.read_text(encoding="utf-8"))
    task = (company.store.select("tasks", id=int(change["task_id"])) or [{"id": int(change["task_id"]), "title": change["title"]}])[0]
    if not verified:
        blocked(company, task, "التعديل ماعدّاش الاختبارات، فماتنشرش.")
        return "الاختبارات وقعت"
    names = apply(path, root)
    branch = f"{BRANCH}{task['id']}"
    git = lambda *a: subprocess.run(["git", *a], cwd=root, check=True, capture_output=True, text=True)  # noqa: E731
    git("checkout", "-B", branch)
    git("add", "--", *names)
    git("-c", "user.name=stratix-agents", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
        "commit", "-m", change["title"], "-m", change["summary"])
    git("push", "--force", "origin", branch)
    body = (f"{change['summary']}\n\n**المطلوب:** {change['request']}\n\n"
            f"اتعمل واتختبر أوتوماتيك (فحص الأنواع، والاختبارات، والـ build): {run_url}\n\nراجع الشكل قبل الـ merge؛ أول ما يتعمل merge بيتنشر.\n\n---\n_من فريق STRATIX (AI agents)._")
    try:
        url = gh._post("/pulls", {"title": change["title"], "head": branch, "base": "main", "body": body})["html_url"]
        what = "Pull Request"
    except Exception:  # noqa: BLE001 — إعداد «Allow Actions to create pull requests» ممكن يبقى مقفول
        url, what = f"https://github.com/{gh.repo}/compare/main...{branch}?expand=1", "صفحة فتح الـ Pull Request"
    company.store.update("tasks", {"status": "done", "result": f"{change['summary']}\n{url}",
                                   "completed_at": datetime.now(timezone.utc).isoformat()}, id=task["id"])
    _log(company, task, True, f"عدّلت الموقع: {change['title']}. التعديل عدّى الاختبارات ومستني تنشره.", {"text": change["summary"], "url": url})
    _need(company, f"merge:{branch}", f"تعديل جاهز على الموقع: {change['title']}", url)
    return f"{what}: {url}"


def out_path() -> Path:
    return Path(os.environ.get("SITE_CHANGE_OUT", "change.json"))
