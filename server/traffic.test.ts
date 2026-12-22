import type { Request } from "express";
import { describe, expect, it } from "vitest";
import { pendingHits, recordView, sourceOf, summarize } from "./traffic";

const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Mobile/15E148 Safari/604.1";
const visit = (path: string, headers: Record<string, string> = {}, ip = "1.1.1.1", method = "GET") => {
  const all: Record<string, string> = { "user-agent": PHONE, host: "stratix.website", ...headers };
  return { method, path, ip, get: (name: string) => all[name.toLowerCase()] } as unknown as Request;
};
const at = Date.parse("2026-12-22T10:00:00Z");

describe("counting views", () => {
  it("counts a second page by the same person as a view, not a visitor", () => {
    expect(recordView(visit("/"), at)).toBe(true);
    expect(recordView(visit("/track", { referer: "https://stratix.website/" }), at)).toBe(true);
    expect(recordView(visit("/", {}, "2.2.2.2"), at)).toBe(true);
    const hits = pendingHits();
    expect(hits.reduce((n, h) => n + h.views, 0)).toBe(3);
    expect(hits.reduce((n, h) => n + h.visitors, 0)).toBe(2);
  });

  it("ignores bots, dashboards, unknown paths, prefetches and writes", () => {
    const before = pendingHits().reduce((n, h) => n + h.views, 0);
    for (const req of [
      visit("/", { "user-agent": "Googlebot/2.1" }),
      visit("/", { "user-agent": "stratix-agents/0.1" }),
      visit("/", { "user-agent": "" }),
      visit("/admin"),
      visit("/hq/"),
      visit("/random-" + "x".repeat(200)),
      visit("/", { "sec-purpose": "prefetch" }),
      visit("/", {}, "3.3.3.3", "POST"),
    ]) expect(recordView(req, at)).toBe(false);
    expect(pendingHits().reduce((n, h) => n + h.views, 0)).toBe(before);
  });

  it("never keeps the visitor's address or browser", () => {
    expect(JSON.stringify(pendingHits())).not.toMatch(/1\.1\.1\.1|iPhone|Safari/);
  });
});

it("maps referrers to a fixed list", () => {
  expect(sourceOf(undefined, "stratix.website")).toBe("direct");
  expect(sourceOf("https://www.google.com.eg/search", "stratix.website")).toBe("google");
  expect(sourceOf("https://l.instagram.com/?u=x", "stratix.website")).toBe("instagram");
  expect(sourceOf("https://stratix.website/", "stratix.website")).toBe("internal");
  expect(sourceOf("https://notgoogle.example/", "stratix.website")).toBe("other");
  expect(sourceOf("not a url", "stratix.website")).toBe("direct");
});

it("splits this week from the week before", () => {
  const row = (day: string, views: number, visitors: number) => ({ day, page: "home", source: "google", device: "mobile", views, visitors });
  const s = summarize([row("2026-12-22", 5, 3), row("2026-12-16", 2, 2), row("2026-12-15", 7, 4), row("2026-12-08", 9, 9)], "2026-12-22");
  expect(s.today).toEqual({ views: 5, visitors: 3 });
  expect(s.last7).toEqual({ views: 7, visitors: 5 });
  expect(s.previous7).toEqual({ views: 7, visitors: 4 });
  expect(s.bySource).toEqual({ google: 5 });
  expect(s.daily).toHaveLength(14);
});
