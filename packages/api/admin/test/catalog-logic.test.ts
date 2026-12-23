import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module shared with the browser
import * as L from "../public/js/screens/catalog-logic.js";
// @ts-expect-error plain JS module shared with the browser
import { moveItem, nearestIndex } from "../public/js/lib/drag.js";

describe("parseYouTubeId", () => {
  it("parses the common URL forms and a bare id", () => {
    const id = "dQw4w9WgXcQ";
    for (const u of [
      `https://www.youtube.com/watch?v=${id}`,
      `https://youtube.com/watch?v=${id}&t=42s`,
      `https://m.youtube.com/watch?feature=share&v=${id}`,
      `https://youtu.be/${id}?si=abc`,
      `https://www.youtube.com/embed/${id}`,
      `https://www.youtube-nocookie.com/embed/${id}`,
      `https://www.youtube.com/shorts/${id}`,
      `https://www.youtube.com/live/${id}`,
      `www.youtube.com/watch?v=${id}`,
      id,
    ]) expect(L.parseYouTubeId(u)).toBe(id);
  });
  it("rejects anything else", () => {
    for (const u of ["", "  ", "https://vimeo.com/123456789", "https://youtube.com/watch?v=short", "https://evil.example/watch?v=dQw4w9WgXcQ", "not a url", null, undefined]) expect(L.parseYouTubeId(u)).toBeNull();
  });
});

describe("formatPublishProblem", () => {
  it("maps the server's problem strings to readable text and a section", () => {
    expect(L.formatPublishProblem("product description_html still contains a [CONFIRM or [TODO marker")).toMatchObject({ section: "details" });
    expect(L.formatPublishProblem("product description_html still contains a [CONFIRM or [TODO marker").text).toContain("description");
    expect(L.formatPublishProblem("product seo_title still contains a [CONFIRM or [TODO marker").section).toBe("seo");
    expect(L.formatPublishProblem("product content (FAQ, in the box, accordions) still contains a [CONFIRM or [TODO marker").section).toBe("content");
    expect(L.formatPublishProblem("the product has no variants")).toMatchObject({ section: "variants" });
    const v = L.formatPublishProblem("variant RM-1 has no NZD price (run a price recompute)");
    expect(v.section).toBe("variants");
    expect(v.text).toContain("RM-1");
    expect(v.text).toContain("NZD");
  });
});

describe("margins", () => {
  it("computes basis points with integers and handles fees", () => {
    // price 149.99, cost US$82.40 at rate 1.5385 (units per USD): cost 126.77 -> margin ~15.5%
    expect(L.marginBp(14999, 8240, 1538500)).toBe(1548);
    // 20% fee-free: price 100.00, cost 80.00 at 1:1
    expect(L.marginBp(10000, 8000, 1000000)).toBe(2000);
    // with 2.9% + 30c fee
    expect(L.marginBp(10000, 8000, 1000000, { bp: 290, fixedMinor: 30 })).toBe(1680);
    expect(L.marginBp(0, 100, 1000000)).toBeNull();
    expect(L.marginBp(1000, -1, 1000000)).toBeNull();
    expect(L.marginBp(1000, 100, 0)).toBeNull();
  });
  it("displays and flags below the floor", () => {
    expect(L.marginDisplay(3100)).toEqual({ text: "31%", tone: "ok" });
    expect(L.marginDisplay(1400)).toEqual({ text: "14%", tone: "low" });
    expect(L.marginDisplay(2000)).toEqual({ text: "20%", tone: "ok" });
    expect(L.marginDisplay(null)).toEqual({ text: "—", tone: "none" });
    expect(L.marginDisplay(1999, 1500).tone).toBe("ok");
  });
  it("sorts (nulls last) and filters below the floor", () => {
    const rows = [{ variant: "b", marginBp: 3000 }, { variant: "a", marginBp: null }, { variant: "c", marginBp: 1400 }];
    expect(L.sortMargins(rows, "margin", "asc").map((r: { variant: string }) => r.variant)).toEqual(["c", "b", "a"]);
    expect(L.sortMargins(rows, "margin", "desc").map((r: { variant: string }) => r.variant)).toEqual(["b", "c", "a"]);
    expect(L.sortMargins(rows, "variant", "asc").map((r: { variant: string }) => r.variant)).toEqual(["a", "b", "c"]);
    expect(L.belowFloor(rows, 2000).map((r: { variant: string }) => r.variant)).toEqual(["c"]);
  });
});

describe("rates", () => {
  it("parses and formats micro-unit rates without floats", () => {
    expect(L.parseRate("0.65")).toBe(650000);
    expect(L.parseRate("1,3125")).toBe(1312500);
    expect(L.parseRate("1")).toBe(1000000);
    expect(L.parseRate("0.000001")).toBe(1);
    for (const bad of ["", "0", "0.0", "-1", "1.1234567", "abc", "1e3"]) expect(L.parseRate(bad)).toBeNull();
    expect(L.formatRate(650000)).toBe("0.65");
    expect(L.formatRate(1312500)).toBe("1.3125");
    expect(L.formatRate(1000000)).toBe("1.00");
    expect(L.formatRate(1)).toBe("0.000001");
  });
  it("converts fee percentages", () => {
    expect(L.percentToBp("2.9")).toBe(290);
    expect(L.percentToBp("2.9%")).toBe(290);
    expect(L.percentToBp("1")).toBe(100);
    expect(L.percentToBp("x")).toBeNull();
    expect(L.bpToPercent(290)).toBe("2.9");
    expect(L.bpToPercent(null)).toBe("");
    expect(L.bpToPercent(100)).toBe("1");
  });
  it("describes rounding and staleness", () => {
    expect(L.describeRounding(1000, 1)).toBe("Up to the next 10.00, ending .99");
    expect(L.describeRounding(500, 5)).toBe("Up to the next 5.00, ending .95");
    expect(L.describeRounding(100, 0)).toBe("Up to the next 1.00");
    const now = Date.parse("2026-12-01T00:00:00Z");
    expect(L.rateAge("2026-11-30 00:00:00", now)).toEqual({ stale: false, days: 1 });
    expect(L.rateAge("2026-11-10 00:00:00", now)).toEqual({ stale: true, days: 21 });
    expect(L.rateAge("", now).stale).toBe(true);
  });
});

describe("products", () => {
  it("slugifies and parses tags", () => {
    expect(L.slugify("Sample GO MAX (128 GB)")).toBe("sample-go-max-128-gb");
    expect(L.slugify("Café  Déjà vu!")).toBe("cafe-deja-vu");
    expect(L.parseTags("Handheld, retro ,Retro\nemulation,")).toEqual(["handheld", "retro", "emulation"]);
  });
  it("formats ranges and stock", () => {
    const money = (n: number, s: string) => `${s}${(n / 100).toFixed(2)}`;
    expect(L.priceRange([14999], "$", money)).toBe("$149.99");
    expect(L.priceRange([19999, 14999], "$", money)).toBe("$149.99 – $199.99");
    expect(L.priceRange([], "$", money)).toBe("—");
    expect(L.stockLabel(4, 4)).toBe("In stock");
    expect(L.stockLabel(0, 4)).toBe("Out of stock");
    expect(L.stockLabel(2, 4)).toBe("2 of 4 in stock");
    expect(L.stockLabel(0, 0)).toBe("No variants");
  });
  it("measures SEO length", () => {
    expect(L.seoLength("", L.SEO_TITLE_RANGE).tone).toBe("empty");
    expect(L.seoLength("x".repeat(20), L.SEO_TITLE_RANGE).tone).toBe("warn");
    expect(L.seoLength("x".repeat(45), L.SEO_TITLE_RANGE)).toMatchObject({ tone: "ok", count: 45 });
    expect(L.seoLength("x".repeat(70), L.SEO_TITLE_RANGE)).toMatchObject({ tone: "over", hint: "10 over: search engines may cut it off" });
  });
  it("maps server issue strings onto field paths", () => {
    expect(L.mapIssues(["title: Required", "variants.0.sku: SKU already exists", "variants[1].basePriceUsdMinor: Expected number", "something odd"])).toEqual({
      title: "Required",
      "variants.0.sku": "SKU already exists",
      "variants.1.basePriceUsdMinor": "Expected number",
      _rest: ["something odd"],
    });
    expect(L.mapIssues(undefined)).toEqual({});
  });
  it("validates the form", () => {
    const e = L.validateProduct({ title: " ", slug: "Bad Slug", descriptionHtml: "<p> </p>", variants: [{ sku: "A", title: "x", baseUsdMinor: 100 }, { sku: "a", title: "", baseUsdMinor: 0 }], media: [{ kind: "image", alt: "" }] });
    expect(Object.keys(e).sort()).toEqual(["descriptionHtml", "media.0.alt", "slug", "title", "variants.1.basePrice", "variants.1.sku", "variants.1.title"]);
    expect(L.validateProduct({ title: "T", slug: "t", descriptionHtml: "<p>x</p>", variants: [{ sku: "A", title: "x", baseUsdMinor: 100 }], media: [{ kind: "image", alt: "ok" }] })).toEqual({});
  });
});

describe("feature blocks", () => {
  const item = (o = {}) => ({ ...L.emptyItem(), r2Key: "media/x.webp", alt: "alt", title: "T", ...o });
  const block = (o = {}) => ({ bgColor: "yellow", tagline: "T", title: "B", items: [item(), item()], ...o });
  it("accepts a valid block", () => expect(L.blockProblems(block())).toEqual([]));
  it("enforces 2 to 6 items (at least 2 only when published)", () => {
    expect(L.blockProblems(block({ items: [item()] }))).toEqual([]);
    expect(L.blockProblems(block({ items: [item()], active: true }))[0].path).toBe("items");
    expect(L.blockProblems(block({ items: Array.from({ length: 7 }, () => item()) }))[0].path).toBe("items");
    expect(L.blockProblems(block({ items: Array.from({ length: 6 }, () => item()) }))).toEqual([]);
  });
  it("requires media, a poster for videos, and a palette colour (text and alt text are optional)", () => {
    const paths = (b: unknown) => L.blockProblems(b).map((p: { path: string }) => p.path);
    expect(paths(block({ items: [item({ alt: "", title: "" }), item()] }))).toEqual([]);
    expect(paths(block({ items: [item({ r2Key: null }), item()] }))).toEqual(["items.0.media"]);
    expect(paths(block({ items: [item({ mediaKind: "video_r2" }), item()] }))).toEqual(["items.0.poster"]);
    expect(paths(block({ items: [item({ mediaKind: "video_r2", posterR2Key: "p" }), item()] }))).toEqual([]);
    expect(paths(block({ items: [item({ mediaKind: "video_youtube", r2Key: null, externalUrl: "https://youtu.be/dQw4w9WgXcQ", posterR2Key: "p" }), item()] }))).toEqual([]);
    expect(paths(block({ items: [item({ mediaKind: "video_youtube", r2Key: null, externalUrl: "nope", posterR2Key: "p" }), item()] }))).toEqual(["items.0.media"]);
    expect(paths(block({ bgColor: "#ff00ff" }))).toEqual(["bgColor"]);
  });
  it("checks button label/link pairs and unconfirmed claims", () => {
    const paths = (b: unknown) => L.blockProblems(b).map((p: { path: string }) => p.path);
    expect(paths(block({ items: [item({ ctaLabel: "Buy" }), item()] }))).toEqual(["items.0.ctaUrl"]);
    expect(paths(block({ items: [item({ ctaUrl: "/x" }), item()] }))).toEqual(["items.0.ctaLabel"]);
    expect(paths(block({ items: [item({ ctaLabel: "Buy", ctaUrl: "javascript:alert(1)" }), item()] }))).toEqual(["items.0.ctaUrl"]);
    expect(paths(block({ items: [item({ bodyHtml: "<p>[CONFIRM battery life]</p>" }), item()], active: true }))).toEqual(["markers"]);
    expect(paths(block({ items: [item({ bodyHtml: "<p>[CONFIRM battery life]</p>" }), item()] }))).toEqual([]); // drafts may hold markers
    expect(L.blockChecklist(block({ items: [item({ bodyHtml: "[TODO]" }), item()] })).some((c: { ok: boolean; text: string }) => !c.ok && /unconfirmed/.test(c.text))).toBe(true);
  });
  it("palette is exactly the six brand tokens and text contrast passes on each", () => {
    expect(L.PALETTE.map((p: { id: string }) => p.id).sort()).toEqual(["cream", "cyan", "ink", "red", "white", "yellow"]);
    for (const p of L.PALETTE) expect(L.contrastRatio(p.hex, p.fg)).toBeGreaterThanOrEqual(4.5);
    expect(L.contrastRatio("#FFFFFF", "#FFFFFF")).toBeCloseTo(1, 5);
    expect(L.contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 3);
  });
  it("picks desktop columns like the board", () => {
    expect([2, 3, 4, 5, 6].map(L.cardColumns)).toEqual([2, 3, 2, 3, 3]);
  });
});

describe("drag helpers", () => {
  it("moves items without mutating", () => {
    const a = [1, 2, 3, 4];
    expect(moveItem(a, 0, 2)).toEqual([2, 3, 1, 4]);
    expect(moveItem(a, 3, 0)).toEqual([4, 1, 2, 3]);
    expect(moveItem(a, 1, 99)).toEqual([1, 3, 4, 2]);
    expect(moveItem(a, 9, 0)).toEqual(a);
    expect(a).toEqual([1, 2, 3, 4]);
  });
  it("finds the nearest rect for a pointer", () => {
    const r = (left: number, top: number) => ({ left, top, width: 100, height: 100 });
    expect(nearestIndex([r(0, 0), r(110, 0), r(0, 110), r(110, 110)], 150, 160)).toBe(3);
    expect(nearestIndex([r(0, 0), r(0, 110)], 50, 10)).toBe(0);
    expect(nearestIndex([], 0, 0)).toBe(-1);
  });
});

describe("localPrice (mirrors packages/shared/src/pricing.ts)", () => {
  it("matches the server engine on known values", () => {
    // USD 97.49 at 1.5385 per USD -> 149.99.. rounds up to next 10 minus 0.01
    expect(L.localPrice(9749, 1538500, 1000, 1)).toBe(14999);
    expect(L.localPrice(10000, 1000000, 1000, 1)).toBe(10999); // exactly on a boundary moves up one step (documented)
    expect(L.localPrice(4299, 1000000, 1000, 1)).toBe(4999);
    expect(L.localPrice(4299, 0, 1000, 1)).toBeNull();
    expect(L.localPrice(4299, 1000000, 1000, 1000)).toBeNull();
  });
});

describe("planListSync", () => {
  const mk = (id: string | null, v = "x") => ({ id, v });
  const changed = (a: { v: string }, b: { v: string }) => a.v !== b.v;
  it("detects nothing to do", () => {
    const p = L.planListSync([mk("a"), mk("b")], [mk("a"), mk("b")], changed);
    expect(p).toEqual({ removed: [], added: [], updated: [], reorder: false });
  });
  it("finds removals, additions, edits", () => {
    const p = L.planListSync([mk("a"), mk("b"), mk("c")], [mk("a", "new"), mk(null, "n"), mk("c")], changed);
    expect(p.removed.map((x: { id: string }) => x.id)).toEqual(["b"]);
    expect(p.added).toHaveLength(1);
    expect(p.updated.map((x: { draft: { id: string } }) => x.draft.id)).toEqual(["a"]);
    expect(p.reorder).toBe(true); // the new item sits before an existing one
  });
  it("appending needs no reorder; moving does", () => {
    expect(L.planListSync([mk("a"), mk("b")], [mk("a"), mk("b"), mk(null)], changed).reorder).toBe(false);
    expect(L.planListSync([mk("a"), mk("b")], [mk("b"), mk("a")], changed).reorder).toBe(true);
    expect(L.planListSync([mk("a"), mk("b"), mk("c")], [mk("a"), mk("c")], changed).reorder).toBe(false);
  });
  it("changedKeys lists differing fields", () => {
    expect(L.changedKeys({ a: 1, b: [1], c: null }, { a: 1, b: [2], c: undefined }, ["a", "b", "c"])).toEqual(["b"]);
  });
});

describe("syncList", () => {
  it("calls removals, updates, creations, then a reorder, and assigns new ids", async () => {
    const calls: string[] = [];
    const draft = [{ id: "b", v: "2" }, { id: null as string | null, v: "n" }, { id: "a", v: "1x" }];
    await L.syncList({
      base: [{ id: "a", v: "1" }, { id: "b", v: "2" }, { id: "c", v: "3" }], draft,
      changed: (a: { v: string }, b: { v: string }) => a.v !== b.v,
      remove: async (b: { id: string }) => { calls.push("rm " + b.id); },
      update: async (d: { id: string }) => { calls.push("up " + d.id); },
      create: async () => { calls.push("add"); return "new1"; },
      reorder: async (ids: string[]) => { calls.push("order " + ids.join(",")); },
    });
    expect(calls).toEqual(["rm c", "up a", "add", "order b,new1,a"]);
    expect(draft[1].id).toBe("new1");
  });
  it("does nothing when nothing changed", async () => {
    const calls: string[] = [];
    const noop = async () => { calls.push("x"); return "i"; };
    await L.syncList({ base: [{ id: "a" }], draft: [{ id: "a" }], changed: () => false, remove: noop, update: noop, create: noop, reorder: noop });
    expect(calls).toEqual([]);
  });
});

describe("syncList safe order", () => {
  it("updates, then creates, then removes", async () => {
    const calls: string[] = [];
    await L.syncList({
      order: "safe", base: [{ id: "a", v: 1 }, { id: "b", v: 1 }], draft: [{ id: "a", v: 2 }, { id: null }],
      changed: (a: { v: number }, b: { v: number }) => a.v !== b.v,
      remove: async (b: { id: string }) => { calls.push("rm " + b.id); }, update: async (d: { id: string }) => { calls.push("up " + d.id); }, create: async () => { calls.push("add"); return "n"; }, reorder: async () => { calls.push("order"); },
    });
    expect(calls).toEqual(["up a", "add", "rm b"]);
  });
});

describe("currency default countries", () => {
  it("parses codes from commas, spaces and lower case, without duplicates", () => {
    expect(L.parseCountryCodes("nz, gb  ca;NZ")).toEqual({ codes: ["NZ", "GB", "CA"] });
    expect(L.parseCountryCodes("")).toEqual({ codes: [] });
  });
  it("rejects anything that is not a two-letter code", () => {
    expect(L.parseCountryCodes("NZ, Canada")).toEqual({ error: expect.stringContaining('"CANADA"') });
    expect(L.parseCountryCodes("N1")).toHaveProperty("error");
  });
  it("finds another currency that already claims a country", () => {
    const list = [{ currency: "USD", countries: ["US"] }, { currency: "CAD", countries: ["CA"] }];
    expect(L.countryClaimedBy(list, "NZD", ["NZ", "CA"])).toEqual({ currency: "CAD", country: "CA" });
    expect(L.countryClaimedBy(list, "CAD", ["CA"])).toBeNull();
    expect(L.countryClaimedBy(list, "NZD", ["NZ"])).toBeNull();
  });
});
