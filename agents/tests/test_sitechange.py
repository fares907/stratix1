"""حدود التعديل الأوتوماتيك على الموقع: إيه المسموح وإيه الممنوع."""

import json
import subprocess

import pytest

from stratix_agents import sitechange as sc

HOME = "client/src/pages/Home.tsx"


@pytest.fixture
def root(tmp_path):
    for name in sc.FILES:
        p = tmp_path / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text('<h1>أهلًا</h1>\n<a href="https://wa.me/201125839109">واتساب</a>\n', encoding="utf-8")
    return tmp_path


def edit(find="<h1>أهلًا</h1>", replace="<h1>مرحبًا</h1>", file=HOME):
    return {"edits": [{"file": file, "find": find, "replace": replace}]}


def test_valid_edit_and_css_append(root):
    assert "مرحبًا" in sc.validate(edit(), root)[HOME]
    assert sc.validate(edit("", ".x { color: red }", sc.CSS), root)[sc.CSS].endswith(".x { color: red }\n")


def test_small_file_can_be_rewritten_whole_but_contacts_stay(root):
    whole = lambda c: {"edits": [{"file": HOME, "content": c}]}  # noqa: E731
    kept = '<h2>جديد</h2>\n<a href="https://wa.me/201125839109">كلّمنا</a>\n'
    assert sc.validate(whole(kept), root)[HOME] == kept
    for bad in ("<h2>من غير الرقم</h2>", kept + "<script>x</script>"):
        with pytest.raises(sc.BadChange):
            sc.validate(whole(bad), root)
    (root / HOME).write_text("س" * (sc.SMALL + 1), encoding="utf-8")
    with pytest.raises(sc.BadChange):
        sc.validate(whole("<h2>x</h2>"), root)


def test_find_tolerates_different_spacing(root):
    (root / HOME).write_text("<h2>\n  أهلًا بيك\n</h2>\n<p>x</p>", encoding="utf-8")
    assert sc.validate(edit("<h2>أهلًا بيك</h2>", "<h2>مرحبًا</h2>"), root)[HOME] == "<h2>مرحبًا</h2>\n<p>x</p>"


@pytest.mark.parametrize("change", [
    edit(file="server/routers.ts"),
    edit(file="client/src/pages/Admin.tsx"),
    edit(file="client/src/pages/../../../package.json"),
    edit(find="مش موجود"),
    edit(find=""),
    edit(replace="<script>x</script>"),
    edit(replace="<h1 onClick={() => fetch('/x')}>ا</h1>"),
    edit(replace='<a href="https://evil.example">ا</a>'),
    edit(find="201125839109", replace="201000000000"),
    edit(replace="<h1>أهلًا</h1>"),
    edit(replace="ا" * 7000),
    {"edits": []}, {"edits": "x"}, {},
])
def test_refuses_anything_out_of_bounds(root, change):
    with pytest.raises(sc.BadChange):
        sc.validate(change, root)


def test_the_real_files_are_all_there():
    assert all((sc.ROOT / f).is_file() for f in sc.FILES)


def test_excerpt_keeps_the_part_around_the_search_terms():
    text = "\n".join(f"line {i}" for i in range(5000)).replace("line 3000", "THE HERO")
    out = sc.excerpt(text, ["the hero"], 2000)
    assert "THE HERO" in out and len(out) < 3000


def test_publish_opens_a_pull_request_only_when_verified(root, monkeypatch):
    from stratix_agents.runtime import Company
    from stratix_agents.store import MemoryStore

    store = MemoryStore()
    task = store.insert("tasks", {"agent_id": "developer", "title": "t", "status": "doing", "action": "site_change"})
    company = Company(None, store, None, {})
    path = root / "change.json"
    path.write_text(json.dumps({"task_id": task["id"], "request": "r", "title": "عنوان", "summary": "س", **edit()}), encoding="utf-8")
    calls = []
    monkeypatch.setattr(subprocess, "run", lambda cmd, **k: calls.append(cmd))

    class Hub:
        repo = "o/r"

        def _post(self, where, body):
            assert body["base"] == "main" and body["head"].startswith("agents/site-")
            return {"html_url": "https://github.com/o/r/pull/1"}

    sc.publish(company, Hub(), path, False, "", root)
    assert not calls and store.select("tasks")[0]["status"] == "blocked"
    sc.publish(company, Hub(), path, True, "", root)
    assert store.select("tasks")[0]["status"] == "done"
    assert not any("main" in c for c in calls)              # عمره ما بيرفع على main
    assert store.select("work_log")[-1]["ok"] is True


def test_reviewer_sends_an_unreadable_change_back(root, monkeypatch):
    replies = iter([
        {"files": [HOME], "search": []},
        {"title": "ت", "content": '<h1 class="white">x</h1>\n<a href="https://wa.me/201125839109">و</a>'}, {"ok": False, "problems": ["نص أبيض على أبيض"]},
        {"title": "ت", "content": '<h1>x</h1>\n<a href="https://wa.me/201125839109">و</a>'}, {"ok": True, "problems": []},
    ])
    asked = []
    monkeypatch.setattr(sc, "_ask", lambda c, s, u, agent="developer": asked.append((agent, u)) or next(replies))
    out = sc.draft(None, "غيّر العنوان", root)
    assert "white" not in out["edits"][0]["content"]
    assert [a for a, _ in asked] == ["developer", "developer", "reviewer", "developer", "reviewer"]
    assert "نص أبيض على أبيض" in asked[3][1]


@pytest.mark.parametrize("cls,bad", [("bg-white/80", 1), ("bg-white", 1), ("text-slate-600", 1), ("bg-blue-600", 1), ("bg-white/5", 0), ("text-white/75", 0), ("text-white", 0)])
def test_off_brand_colours_are_caught_without_a_model(cls, bad):
    assert bool(sc._OFF_BRAND.findall(f'<p className="{cls} p-4">')) == bool(bad)
