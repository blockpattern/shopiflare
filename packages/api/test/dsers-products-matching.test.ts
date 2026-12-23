import { describe, expect, it } from "vitest";
import {
  FUZZY_PAIR_BUDGET, type VariantRef, computeChanges, dsersSourceState, levenshtein, levenshteinBounded, matchRows, normaliseSku, sameUrl, similarity, squashSku, urlKey,
} from "../src/dsers/matching.ts";
import { productRowSignature } from "../src/dsers/templates.ts";
import type { ImportRowIn } from "../src/dsers/types.ts";

const V = (variantId: string, sku: string, slug: string, extra: Partial<VariantRef> = {}): VariantRef => ({
  variantId, sku, productTitle: slug.toUpperCase().replace(/-/g, " "), variantTitle: "Default", productSlug: slug,
  supplierUrl: null, supplierSku: null, dsersProductId: null, hasDsersSource: true, ...extra,
});
const R = (index: number, sku: string, extra: Partial<ImportRowIn> = {}): ImportRowIn => ({ index, productId: "", sku, supplierUrl: "", supplierSku: "", ...extra });

const STORE = [
  V("v1", "RM-GO-MAX", "go-max", { supplierUrl: "https://www.aliexpress.com/item/1005000000000001.html" }),
  V("v2", "RM-GO-ULTRA", "go-ultra", { supplierUrl: "https://www.aliexpress.com/item/1005000000000002.html", supplierSku: "DS-ULTRA-1" }),
  V("v3", "RM-GO-MAX-CASE", "go-max-carry-case"),
];
const one = (row: ImportRowIn, store: VariantRef[] = STORE) => matchRows([row], store).rows[0]!;

describe("normalisation", () => {
  it("normaliseSku trims, folds Unicode (NFKC), upper-cases and collapses spaces", () => {
    expect(normaliseSku("  rm-go-max ")).toBe("RM-GO-MAX");
    expect(normaliseSku("rm   go \t max")).toBe("RM GO MAX");
    expect(normaliseSku("ＲＭ－ＧＯ")).toBe("RM-GO"); // full-width letters and hyphen
    expect(normaliseSku("ﬁt-１２")).toBe("FIT-12"); // ligature and full-width digits
    expect(normaliseSku("")).toBe("");
  });
  it("squashSku removes everything that is not a letter or digit, keeping non-Latin letters", () => {
    expect(squashSku("rm-go_max / 2")).toBe("RMGOMAX2");
    expect(squashSku("日本-語 1")).toBe("日本語1");
    expect(squashSku("---")).toBe("");
  });
  it("urlKey keeps host + path only", () => {
    expect(urlKey("https://www.aliexpress.com/item/123.html?spm=a&x=1#top")).toBe("aliexpress.com/item/123.html");
    expect(urlKey("HTTP://AliExpress.com/Item/123.html/")).toBe("aliexpress.com/item/123.html");
    expect(urlKey("aliexpress.com/item/123.html")).toBe("aliexpress.com/item/123.html");
    expect(urlKey("ftp://aliexpress.com/x")).toBeNull();
    expect(urlKey("not a link")).toBeNull();
    expect(urlKey("")).toBeNull();
    expect(urlKey(null)).toBeNull();
  });
  it("sameUrl ignores the query, www and a trailing slash; falls back to a trimmed text compare for non-links", () => {
    expect(sameUrl("https://a.com/x?y=1", "https://www.a.com/x/")).toBe(true);
    expect(sameUrl("https://a.com/x", "https://a.com/y")).toBe(false);
    expect(sameUrl(null, "")).toBe(true);
    expect(sameUrl("junk", " junk ")).toBe(true);
  });
});

describe("levenshtein", () => {
  it("matches the textbook distances", () => {
    expect(levenshtein("kitten", "sitting")).toBe(3);
    expect(levenshtein("", "abc")).toBe(3);
    expect(levenshtein("abc", "")).toBe(3);
    expect(levenshtein("same", "same")).toBe(0);
    expect(levenshtein("flaw", "lawn")).toBe(2);
  });
  it("similarity is 1 - distance / longer length", () => {
    expect(similarity("RM-GO-MAX", "RM-GO-MAZ")).toBeCloseTo(8 / 9, 10);
    expect(similarity("", "")).toBe(1);
    expect(similarity("abc", "xyz")).toBe(0);
  });
  it("the bounded version agrees with a plain DP and stops early above the ceiling (random strings)", () => {
    const naive = (a: string, b: string): number => {
      const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
      for (let j = 1; j <= b.length; j++) d[0]![j] = j;
      for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      return d[a.length]![b.length]!;
    };
    let seed = 12345;
    const rnd = (n: number): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
    const word = (): string => Array.from({ length: rnd(9) }, () => "ABC-"[rnd(4)]).join("");
    for (let i = 0; i < 400; i++) {
      const a = word();
      const b = word();
      const truth = naive(a, b);
      expect(levenshtein(a, b)).toBe(truth);
      for (const max of [0, 1, 2, 3, 5]) {
        const got = levenshteinBounded(a, b, max).distance;
        expect(got).toBe(truth <= max ? truth : max + 1);
      }
    }
  });
});

describe("matchRows: exact", () => {
  it("an identical SKU is exact with score 1 and the reason 'Same SKU'", () => {
    const r = one(R(0, "RM-GO-MAX"));
    expect(r.match).toBe("exact");
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0]).toMatchObject({ variantId: "v1", score: 1, reasons: ["Same SKU"] });
  });
  it("capitals and spaces around the SKU do not matter (exact, with a plainer reason)", () => {
    const r = one(R(0, "  rm-go-max  "));
    expect(r.match).toBe("exact");
    expect(r.candidates[0]).toMatchObject({ variantId: "v1", score: 1 });
    expect(r.candidates[0]!.reasons[0]).toContain("apart from capitals");
  });
  it("inner runs of spaces collapse: 'RM GO  MAX' is not RM-GO-MAX but 'rm go  max' equals 'RM GO MAX'", () => {
    const store = [V("a", "RM GO MAX", "a")];
    expect(one(R(0, "rm go    max"), store).match).toBe("exact");
    expect(one(R(0, "RM-GO-MAX"), store).match).toBe("suggested"); // punctuation only: 0.95
  });
  it("Unicode full-width characters fold to plain ones (NFKC)", () => {
    expect(one(R(0, "ＲＭ－ＧＯ－ＭＡＸ")).match).toBe("exact");
  });
  it("two store SKUs that differ only by case: an identical one wins, otherwise both are offered", () => {
    const store = [V("lo", "abc-1", "p1"), V("up", "ABC-1", "p2")];
    expect(one(R(0, "abc-1"), store)).toMatchObject({ match: "exact", candidates: [{ variantId: "lo" }] });
    expect(one(R(0, "ABC-1"), store)).toMatchObject({ match: "exact", candidates: [{ variantId: "up" }] });
    const r = one(R(0, "Abc-1"), store);
    expect(r.match).toBe("suggested");
    expect(r.candidates.map((c) => c.variantId).sort()).toEqual(["lo", "up"]);
    expect(r.note).toContain("More than one variant");
  });
});

describe("matchRows: suggestions", () => {
  it("punctuation only: SKU equality after removing non-alphanumerics scores 0.95", () => {
    const r = one(R(0, "RMGOMAX"));
    expect(r.match).toBe("suggested");
    expect(r.candidates[0]).toMatchObject({ variantId: "v1", score: 0.95 });
    expect(r.candidates[0]!.reasons[0]).toContain("punctuation");
  });
  it("contains with a length ratio >= 0.6 scores 0.8", () => {
    const r = one(R(0, "GO-MAX-CASE"));
    expect(r.match).toBe("suggested");
    expect(r.candidates[0]).toMatchObject({ variantId: "v3", score: 0.8 });
    expect(r.candidates[0]!.reasons).toContain("One SKU contains the other");
  });
  it("contains with a short fragment (ratio < 0.6) is not enough", () => {
    const r = one(R(0, "MAX"));
    expect(r.match).toBe("none");
    expect(r.candidates).toEqual([]);
  });
  it("a one-character typo is found by edit distance: score = similarity * 0.8", () => {
    const r = one(R(0, "RM-GO-MAZ"));
    expect(r.match).toBe("suggested");
    expect(r.candidates[0]).toMatchObject({ variantId: "v1", score: 0.71 });
    expect(r.candidates[0]!.reasons[0]).toMatch(/very similar \(89% the same\)/);
  });
  it("similarity below 0.75 is not a candidate", () => {
    expect(one(R(0, "RM-GO-QQQQ")).match).toBe("none");
  });
  it("the same product named in the file plus a similar SKU scores 0.85", () => {
    const r = one(R(0, "RM-GO-MAX-BK", { productId: "go-max" }));
    expect(r.match).toBe("suggested");
    expect(r.candidates[0]).toMatchObject({ variantId: "v1", score: 0.85 });
    expect(r.candidates[0]!.reasons.join(" ")).toContain("Same product (go-max)");
  });
  it("the product id can be a title or the frozen DSers id too", () => {
    const store = [V("a", "ZED-100", "slug-a", { dsersProductId: "old-id-7" })];
    expect(one(R(0, "ZED-10X", { productId: "OLD-ID-7" }), store).candidates[0]).toMatchObject({ variantId: "a" });
    expect(one(R(0, "ZED-10X", { productId: "slug a" }), store).candidates[0]).toMatchObject({ variantId: "a" }); // title of slug-a is "SLUG A"
  });
  it("the same product but an unrelated SKU is not a match", () => {
    expect(one(R(0, "QWERTY", { productId: "go-max" })).match).toBe("none");
  });
  it("a supplier link already on a variant scores 0.9, ignoring query, www and case", () => {
    const r = one(R(0, "UNKNOWN-SKU", { supplierUrl: "http://aliexpress.com/Item/1005000000000001.html?spm=zzz" }));
    expect(r.match).toBe("suggested");
    expect(r.candidates[0]).toMatchObject({ variantId: "v1", score: 0.9, reasons: ["Same supplier link already on this variant"] });
  });
  it("a supplier SKU already on a variant scores 0.85, case-insensitive", () => {
    const r = one(R(0, "UNKNOWN-SKU", { supplierSku: "ds-ultra-1" }));
    expect(r.candidates[0]).toMatchObject({ variantId: "v2", score: 0.85, reasons: ["Same supplier SKU already on this variant"] });
  });
  it("link and supplier SKU on the same variant is a stronger sign (0.95)", () => {
    const r = one(R(0, "UNKNOWN-SKU", { supplierUrl: "https://www.aliexpress.com/item/1005000000000002.html", supplierSku: "DS-ULTRA-1" }));
    expect(r.candidates[0]).toMatchObject({ variantId: "v2", score: 0.95 });
    expect(r.candidates[0]!.reasons).toContain("Same supplier link and supplier SKU");
  });
  it("variants of one product share the link: the one with the closer SKU ranks first", () => {
    const url = "https://www.aliexpress.com/item/777.html";
    const store = [V("red", "WIDGET-RED", "w", { supplierUrl: url }), V("blue", "WIDGET-BLUE", "w", { supplierUrl: url })];
    const r = one(R(0, "WIDGET-BLU", { supplierUrl: url }), store);
    expect(r.candidates.map((c) => c.variantId)).toEqual(["blue", "red"]);
  });
  it("candidates are best first, at most 5, all >= 0.6", () => {
    const store = Array.from({ length: 8 }, (_, i) => V(`c${i}`, `ABC-${i}-X`, `p${i}`));
    const r = one(R(0, "ABC"), store);
    // "ABC" is contained in each (ratio 3/5 = 0.6) but not exact
    expect(r.candidates).toHaveLength(5);
    for (let i = 1; i < r.candidates.length; i++) expect(r.candidates[i - 1]!.score).toBeGreaterThanOrEqual(r.candidates[i]!.score);
    expect(r.candidates.every((c) => c.score >= 0.6)).toBe(true);
  });
  it("a row with no SKU can still be found by its supplier link; with nothing at all it is 'none' with a note", () => {
    expect(one(R(0, "", { supplierUrl: "https://www.aliexpress.com/item/1005000000000001.html" })).candidates[0]).toMatchObject({ variantId: "v1" });
    const r = one(R(0, ""));
    expect(r.match).toBe("none");
    expect(r.note).toContain("no SKU");
  });
  it("no match at all: 'none', no candidates, nothing changes", () => {
    const r = one(R(0, "ZZZ-999", { supplierUrl: "https://example.com/other" }));
    expect(r).toMatchObject({ match: "none", candidates: [], changes: [], conflicts: false });
    expect(r.note).toContain("Nothing is created");
  });
  it("an empty store gives 'none' for every row", () => {
    expect(matchRows([R(0, "A"), R(1, "B")], []).counts).toMatchObject({ none: 2, exact: 0 });
  });
});

describe("matchRows: duplicates in the file", () => {
  it("two rows with the same SKU (after normalising) are both 'duplicate' and name each other", () => {
    const res = matchRows([R(4, "RM-GO-MAX"), R(9, " rm-go-max"), R(11, "RM-GO-ULTRA")], STORE);
    expect(res.rows.map((r) => r.match)).toEqual(["duplicate", "duplicate", "exact"]);
    expect(res.rows[0]!.note).toContain("9");
    expect(res.rows[1]!.note).toContain("4");
    expect(res.counts).toMatchObject({ duplicate: 2, exact: 1, suggested: 0, none: 0 });
  });
  it("three rows name the other two", () => {
    const res = matchRows([R(1, "X"), R(2, "x"), R(3, "X ")], []);
    expect(res.rows[0]!.note).toContain("2, 3");
    expect(res.counts.duplicate).toBe(3);
  });
  it("rows without a SKU are never duplicates of each other", () => {
    expect(matchRows([R(0, ""), R(1, "")], STORE).counts).toMatchObject({ duplicate: 0, none: 2 });
  });
});

describe("matchRows: changes, conflicts, counts", () => {
  const filled = [V("v1", "SKU-1", "p1", { supplierUrl: "https://a.com/x", supplierSku: "S1", dsersProductId: "pid-1" })];
  it("lists only the fields that differ and flags a different non-empty current value as a conflict", () => {
    const r = one(R(0, "SKU-1", { productId: "pid-1", supplierUrl: "https://a.com/y", supplierSku: "S1" }), filled);
    expect(r.changes).toEqual([{ field: "supplierUrl", current: "https://a.com/x", incoming: "https://a.com/y" }]);
    expect(r.conflicts).toBe(true);
  });
  it("filling an empty field is a change without a conflict", () => {
    const r = one(R(0, "RM-GO-MAX", { productId: "go-max", supplierSku: "S-9" }));
    expect(r.changes).toEqual([
      { field: "supplierSku", current: null, incoming: "S-9" },
      { field: "dsersProductId", current: null, incoming: "go-max" },
    ]);
    expect(r.conflicts).toBe(false);
  });
  it("a link that only differs by query, www or trailing slash is not a change", () => {
    expect(one(R(0, "SKU-1", { supplierUrl: "https://www.a.com/x/?utm=1" }), filled).changes).toEqual([]);
  });
  it("empty values in the file never change anything", () => {
    const r = one(R(0, "SKU-1"), filled);
    expect(r.changes).toEqual([]);
    expect(r.conflicts).toBe(false);
  });
  it("counts: unchanged and conflicts are tallied over exact and suggested rows", () => {
    const res = matchRows(
      [R(0, "SKU-1", { productId: "pid-1", supplierUrl: "https://a.com/x", supplierSku: "S1" }), R(1, "SKU-1X", { supplierSku: "OTHER" }), R(2, "NOPE-NOPE")],
      filled,
    );
    expect(res.counts).toEqual({ exact: 1, suggested: 1, none: 1, duplicate: 0, unchanged: 1, conflicts: 1 });
  });
  it("computeChanges works on its own", () => {
    expect(computeChanges({ productId: "", supplierUrl: "", supplierSku: "" }, { supplierUrl: "u", supplierSku: "s", dsersProductId: "d" })).toEqual({ changes: [], conflicts: false });
  });
});

describe("matchRows: notInFile and the work budget", () => {
  it("counts DSers-source variants whose SKU is not in the file (a suggested target counts as in the file)", () => {
    const store = [...STORE, V("nosrc", "NO-SOURCE", "n", { hasDsersSource: false })];
    expect(matchRows([R(0, "RM-GO-MAX")], store).notInFile).toBe(2); // ULTRA and CASE
    expect(matchRows([R(0, "RM-GO-MAZ")], store).notInFile).toBe(2); // suggested to v1
    expect(matchRows([R(0, "RM-GO-MAX"), R(1, "RM-GO-ULTRA"), R(2, "RM-GO-MAX-CASE")], store).notInFile).toBe(0);
  });
  it("when the close comparison budget is spent, later rows still get exact and link matches plus a note", () => {
    const store = Array.from({ length: 400 }, (_, i) => V(`v${i}`, `STORE-${String(i).padStart(4, "0")}`, `s${i}`));
    store.push(V("linked", "LINKED-ONE", "l", { supplierUrl: "https://a.com/linked" }));
    const rows = Array.from({ length: Math.ceil(FUZZY_PAIR_BUDGET / store.length) + 20 }, (_, i) => R(i, `NOT-A-MATCH-${i}`));
    rows.push(R(rows.length, "STORE-0007")); // exact still works
    rows.push(R(rows.length, "ANOTHER", { supplierUrl: "https://a.com/linked" })); // link still works
    const res = matchRows(rows, store);
    const skipped = res.rows.filter((r) => r.note?.includes("Too many rows"));
    expect(skipped.length).toBeGreaterThan(0);
    expect(res.rows[res.rows.length - 2]!.match).toBe("exact");
    expect(res.rows[res.rows.length - 1]).toMatchObject({ match: "suggested", candidates: [{ variantId: "linked" }] });
    expect(res.rows[0]!.note).not.toContain("Too many");
  });
});

describe("dsersSourceState", () => {
  const base: Parameters<typeof dsersSourceState>[0] = { productSlug: "go-max", sku: "RM-GO-MAX", dsersProductId: null, supplierUrl: "https://a.com/x", supplierSku: "S1", sentAt: null, sentSig: null, mappedAt: null };
  const sigOf = (over: Partial<typeof base> = {}): string => {
    const s = { ...base, ...over };
    return productRowSignature({ productId: s.dsersProductId ?? s.productSlug, sku: s.sku, supplierUrl: s.supplierUrl, supplierSku: s.supplierSku });
  };
  it("unsent until sent; sent; mapped; changed when any of the four values differs", () => {
    expect(dsersSourceState(base)).toBe("unsent");
    const sent = { ...base, sentAt: "2026-12-10 01:00:00", sentSig: sigOf() };
    expect(dsersSourceState(sent)).toBe("sent");
    expect(dsersSourceState({ ...sent, mappedAt: "2026-12-10 02:00:00" })).toBe("mapped");
    expect(dsersSourceState({ ...sent, supplierSku: "S2" })).toBe("changed");
    expect(dsersSourceState({ ...sent, supplierUrl: null })).toBe("changed");
    expect(dsersSourceState({ ...sent, sku: "RM-GO-MAX-2" })).toBe("changed");
    expect(dsersSourceState({ ...sent, mappedAt: "x", supplierSku: "S2" })).toBe("changed"); // changed beats mapped
  });
  it("a frozen product id protects the state from a slug edit; without one the slug edit shows as changed", () => {
    const frozen = { ...base, dsersProductId: "go-max", sentAt: "t", sentSig: sigOf({ dsersProductId: "go-max" }) };
    expect(dsersSourceState({ ...frozen, productSlug: "go-max-renamed" })).toBe("sent");
    const unfrozen = { ...base, sentAt: "t", sentSig: sigOf() };
    expect(dsersSourceState({ ...unfrozen, productSlug: "go-max-renamed" })).toBe("changed");
  });
  it("a sent source with no stored signature counts as changed", () => {
    expect(dsersSourceState({ ...base, sentAt: "t", sentSig: null })).toBe("changed");
  });
});
