import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module shared with the browser
import * as L from "../public/js/screens/ops-logic.js";

describe("marquee SALE guard", () => {
  const base = { enabled: true, speedSeconds: 38 };
  it("detects sale and discount wording", () => {
    for (const t of ["SALE!", "Summer sale", "20% OFF", "20 % off today", "Clearance", "Discount codes inside", "Percent off"]) expect(L.claimsSale(t), t).toBe(true);
    for (const t of ["Shipping included", "12-month warranty", "Wholesale partners", "Salesforce"]) expect(L.claimsSale(t), t).toBe(false);
  });
  it("blocks a sale item unless a genuine sale is confirmed", () => {
    const m = { ...base, items: ["SHIPPING INCLUDED", "SALE NOW ON"] };
    expect(L.marqueeProblems(m, { genuineSale: false }).join(" ")).toMatch(/genuine sale/i);
    expect(L.marqueeProblems(m, { genuineSale: true })).toEqual([]);
  });
  it("accepts approved claims with no tick", () => expect(L.marqueeProblems({ ...base, items: ["SHIPPING INCLUDED", "12-MONTH WARRANTY"] })).toEqual([]));
  it("validates items, speed and placeholders", () => {
    expect(L.marqueeProblems({ ...base, items: [] }).length).toBe(1);
    expect(L.marqueeProblems({ enabled: false, speedSeconds: 38, items: [] })).toEqual([]);
    expect(L.marqueeProblems({ ...base, items: ["x".repeat(81)] }).join()).toMatch(/longer/);
    expect(L.marqueeProblems({ ...base, speedSeconds: 5, items: ["a"] }).join()).toMatch(/Speed/);
    expect(L.marqueeProblems({ ...base, items: ["Chip [CONFIRM]"] }).join()).toMatch(/unconfirmed/);
  });
  it("applies the same guard to the announcement", () => {
    expect(L.announcementProblems({ enabled: true, text: "Big sale", url: "" }).join()).toMatch(/genuine sale/i);
    expect(L.announcementProblems({ enabled: true, text: "Big sale", url: "" }, { genuineSale: true })).toEqual([]);
    expect(L.announcementProblems({ enabled: true, text: "", url: "" }).length).toBe(1);
    expect(L.announcementProblems({ enabled: true, text: "Hi", url: "javascript:alert(1)" }).length).toBe(1);
  });
});

describe("isSafeLink (same rule as the server)", () => {
  it("accepts site paths, https, mailto and tel", () => {
    for (const u of ["/collections/all", "https://example.com/x", "mailto:a@b.co", "tel:+61255500000", "tel:02 5550 0000"]) expect(L.isSafeLink(u), u).toBe(true);
  });
  it("rejects everything else", () => {
    for (const u of ["", "javascript:alert(1)", "http://example.com", "//evil.test", "/a\\b", "/with space", "relative/path", "data:text/html,x"]) expect(L.isSafeLink(u), u).toBe(false);
  });
});

describe("home section validation", () => {
  const mk = (type: string, data: object, enabled = true) => ({ id: "s1", type, enabled, data: { ...L.defaultSectionData(type), ...data } });
  it("requires a hero headline and paired button fields", () => {
    expect(L.sectionProblems(mk("hero", {})).join()).toMatch(/headline/);
    expect(L.sectionProblems(mk("hero", { headline: "Hi" }))).toEqual([]);
    expect(L.sectionProblems(mk("hero", { headline: "Hi", primaryCta: { label: "Go", url: "" } })).join()).toMatch(/add a link/);
    expect(L.sectionProblems(mk("hero", { headline: "Hi", primaryCta: { label: "Go", url: "javascript:x" } })).join()).toMatch(/must be a site path/);
    expect(L.sectionProblems(mk("hero", { headline: "Hi", image: { r2Key: "k", alt: "" } })).join()).toMatch(/alt text/);
  });
  it("skips disabled sections", () => expect(L.sectionProblems(mk("hero", {}, false))).toEqual([]));
  it("product rows depend on their source", () => {
    expect(L.sectionProblems(mk("product_row", { title: "T", source: "collection" })).join()).toMatch(/choose which category/);
    expect(L.sectionProblems(mk("product_row", { title: "T", source: "slugs" })).join()).toMatch(/at least one product/);
    expect(L.sectionProblems(mk("product_row", { title: "T", source: "featured", limit: 13 })).join()).toMatch(/between 1 and 12/);
    expect(L.sectionProblems(mk("product_row", { title: "T", source: "featured", limit: 4 }))).toEqual([]);
  });
  it("covers steps, faq, feature, text and signup", () => {
    expect(L.sectionProblems(mk("delivery_steps", { steps: [] })).join()).toMatch(/at least one step/);
    expect(L.sectionProblems(mk("delivery_steps", { steps: [{ label: "", title: "", body: "" }] })).join()).toMatch(/step 1 needs a title/);
    expect(L.sectionProblems(mk("faq", { items: [{ question: "Q", answer: "" }] })).join()).toMatch(/question 1/);
    expect(L.sectionProblems(mk("feature", { layout: null, youtubeId: "dQw4w9WgXcQ" })).join()).toMatch(/poster/);
    expect(L.sectionProblems(mk("feature", { layout: null, title: "T", youtubeId: "bad" })).join()).toMatch(/valid YouTube/);
    expect(L.sectionProblems(mk("feature", { layout: "cards" })).join()).toMatch(/title or some cards/);
    expect(L.sectionProblems(mk("feature", {})).join()).toMatch(/add a picture/); // a new block starts as media left
    expect(L.sectionProblems(mk("feature", { layout: null, items: [{ icon: null, title: "", body: "x" }] })).join()).toMatch(/card 1 needs a title/);
    expect(L.sectionProblems(mk("feature", { layout: null, items: [{ icon: null, title: "Fast", body: "" }] }))).toEqual([]);
    expect(L.sectionProblems(mk("text", { quote: "Only a quote" }))).toEqual([]);
    expect(L.sectionProblems(mk("text", { title: "T", cta: { label: "Go", url: "javascript:x" } })).join()).toMatch(/button/i);
    expect(L.sectionProblems(mk("feature", { layout: null, youtubeId: "dQw4w9WgXcQ", poster: { r2Key: "media/p.png", alt: "" } }))).toEqual([]); // a video needs no text
    expect(L.sectionProblems(mk("text", {})).join()).toMatch(/add a title/);
    expect(L.sectionProblems(mk("email_signup", {})).join()).toMatch(/title/);
    expect(L.sectionProblems(mk("collections", {}))).toEqual([]);
    expect(L.sectionProblems(mk("trust_strip", {}))).toEqual([]);
  });
  it("blocks unconfirmed placeholders in any field", () => expect(L.sectionProblems(mk("text", { body: "Chipset [CONFIRM]" })).join()).toMatch(/unconfirmed/));
  it("every type has a default and a label", () => { for (const t of L.SECTION_ORDER) { expect(L.SECTION_TYPES[t].label).toBeTruthy(); expect(L.defaultSectionData(t)).toBeTypeOf("object"); } expect(L.SECTION_ORDER).toHaveLength(10); });
  it("link cards: a bad card link is a problem; cleanSection keeps url and label, drops a label without a link, and nulls an unknown band colour", () => {
    const f = (items: unknown[], extra: Record<string, unknown> = {}) => mk("feature", { layout: "cards", title: "Fine print", items, ...extra });
    expect(L.sectionProblems(f([{ title: "Shipping", url: "/policies/shipping-policy" }, { title: "Call", url: "tel:+61255500000" }]))).toEqual([]);
    expect(L.sectionProblems(f([{ title: "Bad", url: "javascript:alert(1)" }])).join()).toMatch(/card 1: the link must be/);
    const c = L.cleanSection(f([{ icon: "shipping", title: "Shipping", body: "b", url: " /policies/shipping-policy ", linkLabel: "Read it" }, { title: "Plain", body: "p", url: "", linkLabel: "orphan" }], { cardsTone: "red" })).data;
    expect(c.items[0]).toEqual({ icon: "shipping", title: "Shipping", body: "b", url: "/policies/shipping-policy", linkLabel: "Read it" });
    expect(c.items[1]).toEqual({ icon: null, title: "Plain", body: "p", url: null, linkLabel: "" });
    expect(c.cardsTone).toBe("red");
    expect(L.cleanSection(f([{ title: "x" }], { cardsTone: "magenta" })).data.cardsTone).toBeNull();
    expect(L.cleanSection(f([{ title: "x" }])).data.cardsTone).toBeNull();
  });

  it("cleanSection nulls empty buttons and drops blank rows", () => {
    const c = L.cleanSection(mk("hero", { headline: "Hi", primaryCta: { label: "", url: "" }, badgeText: " ", image: { r2Key: null, externalUrl: null, alt: "" } }));
    expect(c.data.primaryCta).toBeNull(); expect(c.data.badgeText).toBeNull(); expect(c.data.image).toBeNull();
    expect(L.cleanSection(mk("faq", { items: [{ question: "", answer: "" }, { question: "Q", answer: "A" }] })).data.items).toHaveLength(1);
    expect(L.cleanSection(mk("product_row", { title: "T", source: "featured", productSlugs: ["a"], collectionSlug: "x" })).data).toMatchObject({ productSlugs: [], collectionSlug: null });
  });
  it("newSection gives unique ids that satisfy the server id rule", () => {
    const a = L.newSection("hero"), b = L.newSection("hero");
    expect(a.id).not.toBe(b.id);
    expect(a.id).toMatch(/^[a-zA-Z0-9_-]{1,40}$/);
  });
  it("describes sections", () => {
    expect(L.describeSection(mk("delivery_steps", { steps: [{}, {}, {}] }))).toBe("3 steps");
    expect(L.describeSection(mk("product_row", { source: "slugs", productSlugs: ["a"] }))).toBe("1 product picked");
    expect(L.describeSection(mk("faq", { items: [] }))).toMatch(/Questions/);
  });
  it("limits the number of sections", () => expect(L.sectionsProblems(Array.from({ length: 31 }, () => mk("trust_strip", {}))).join()).toMatch(/at most 30/));
});

describe("youtube ids", () => {
  it("parses ids and common urls", () => {
    expect(L.parseYoutubeId("dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(L.parseYoutubeId("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3")).toBe("dQw4w9WgXcQ");
    expect(L.parseYoutubeId("https://youtu.be/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(L.parseYoutubeId("https://example.com/x")).toBeNull();
  });
});

describe("footer, trust strip and policy copy", () => {
  it("requires the disclaimer and valid links", () => {
    expect(L.footerProblems({ disclaimer: "", columns: [] }).join()).toMatch(/disclaimer/);
    expect(L.footerProblems({ disclaimer: "x", columns: [{ title: "Shop", links: [{ label: "A", url: "nope" }] }] }).join()).toMatch(/site path/);
    expect(L.footerProblems({ disclaimer: "x", columns: [{ title: "Shop", links: [{ label: "A", url: "/a" }] }] })).toEqual([]);
  });
  it("limits trust badges", () => {
    expect(L.trustProblems({ title: "T", items: Array.from({ length: 7 }, () => ({ icon: "star", label: "x" })) }).join()).toMatch(/At most 6/);
    expect(L.trustProblems({ title: "T", items: [{ icon: "star", label: "" }] }).length).toBe(1);
  });
  it("requires every policy statement and the footnote when starred", () => {
    const ok = { dispatch: "Ships soon*", deliveryFootnote: "*Estimates", warranty: "w", returns: "r", shipping: "s" };
    expect(L.policyProblems(ok)).toEqual([]);
    expect(L.policyProblems({ ...ok, returns: "" }).join()).toMatch(/Returns is required/);
    expect(L.policyProblems({ ...ok, deliveryFootnote: "" }).length).toBeGreaterThan(0);
    expect(L.policyProblems({ ...ok, shipping: "x".repeat(101) }).join()).toMatch(/longer than 100/);
    expect(L.policyProblems({ ...ok, warranty: "[TODO]" }).join()).toMatch(/unconfirmed/);
  });
});

describe("pages", () => {
  it("validates title, slug and body", () => {
    expect(L.pageProblems({ title: "", slug: "a", bodyMd: "x" }).length).toBe(1);
    expect(L.pageProblems({ title: "T", slug: "Bad Slug", bodyMd: "x" }).join()).toMatch(/address/);
    expect(L.pageProblems({ title: "T", slug: "returns-policy", bodyMd: "x" })).toEqual([]);
  });
  it("[CONFIRM and [TODO block publishing", () => {
    expect(L.blocksPublishing({ title: "T", bodyMd: "Chipset [CONFIRM WITH SUPPLIER]" })).toBe(true);
    expect(L.blocksPublishing({ title: "T", bodyMd: "see [todo]" })).toBe(true);
    expect(L.blocksPublishing({ title: "T", bodyMd: "fine" })).toBe(false);
  });
  it("parses imported markdown files", () => {
    const p = L.parseImportedPage("returns-policy.md", "# Returns and refunds\n\nFaulty items only.");
    expect(p).toMatchObject({ slug: "returns-policy", title: "Returns and refunds", kind: "policy", bodyMd: "Faulty items only.", published: false });
    expect(L.parseImportedPage("About_Us.md", "No heading here").title).toBe("About Us");
    expect(L.parseImportedPage("about.md", "x").kind).toBe("page");
  });
  it("splits pasted text into several pages", () => {
    const parts = L.splitPastedPages("<!-- file: a.md -->\n# A\nbody a\n<!-- file: b.md -->\n# B\nbody b");
    expect(parts.map((x: { name: string }) => x.name)).toEqual(["a.md", "b.md"]);
    expect(L.splitPastedPages("# Only one")).toHaveLength(1);
  });
  it("slugifies", () => { expect(L.slugify("Returns & Refunds!")).toBe("returns-refunds"); expect(L.isSlug("a-b-1")).toBe(true); expect(L.isSlug("-a")).toBe(false); });
  it("diffs lines", () => {
    const d = L.lineDiff("a\nb\nc", "a\nc\nd");
    expect(d.filter((x: { kind: string }) => x.kind === "del").map((x: { text: string }) => x.text)).toEqual(["b"]);
    expect(d.filter((x: { kind: string }) => x.kind === "add").map((x: { text: string }) => x.text)).toEqual(["d"]);
  });
});

describe("navigation", () => {
  it("validates labels, links and sizes", () => {
    expect(L.navProblems({ header: [{ label: "Shop", url: "/collections/all" }], footer: [] })).toEqual([]);
    expect(L.navProblems({ header: [{ label: "", url: "/x" }], footer: [] }).length).toBe(1);
    expect(L.navProblems({ header: [{ label: "X", url: "http://x.test" }], footer: [] }).length).toBe(1);
    expect(L.navProblems({ header: Array.from({ length: 13 }, () => ({ label: "a", url: "/a" })), footer: [] }).join()).toMatch(/at most 12/);
    expect(L.navProblems({ header: [], footer: Array.from({ length: 30 }, () => ({ label: "a", url: "/a" })) })).toEqual([]);
  });
  it("moves items without mutating", () => {
    const a = [1, 2, 3];
    expect(L.moveItem(a, 0, 2)).toEqual([2, 3, 1]);
    expect(a).toEqual([1, 2, 3]);
    expect(L.moveItem(a, 2, -5)).toEqual([3, 1, 2]);
  });
});

describe("settings logic", () => {
  it("parses percentages to basis points with integers only", () => {
    expect(L.parsePercentToBp("10")).toBe(1000);
    expect(L.parsePercentToBp("7.5%")).toBe(750);
    expect(L.parsePercentToBp("0,25")).toBe(25);
    expect(L.parsePercentToBp("abc")).toBeNull();
    expect(L.parsePercentToBp("1.234")).toBeNull();
    expect(L.bpToPercentText(1000)).toBe("10");
    expect(L.bpToPercentText(750)).toBe("7.5");
  });
  it("computes the tax inside a tax-inclusive price like the server (half up)", () => {
    expect(L.inclusiveTaxPortion(14999, 1000)).toBe(1364); // matches the server test (the API doc example says 1363, which is a typo)
    expect(L.inclusiveTaxPortion(11000, 1000)).toBe(1000);
    expect(L.inclusiveTaxPortion(100, 0)).toBe(0);
  });
  it("validates tax, checkout, brand, markets", () => {
    expect(L.taxProblems({ mode: "none", ratePercent: "" })).toEqual([]);
    expect(L.taxProblems({ mode: "gst_inclusive", ratePercent: "" }).length).toBe(1);
    expect(L.taxProblems({ mode: "gst_inclusive", ratePercent: "10" })).toEqual([]);
    expect(L.checkoutProblems({ maxQty: 5 })).toEqual([]);
    expect(L.checkoutProblems({ maxQty: 11 }).length).toBe(1);
    expect(L.checkoutProblems({ maxQty: 1.5 }).length).toBe(1);
    expect(L.brandProblems({ name: "", supportEmail: "bad" }).length).toBe(2);
    expect(L.brandProblems({ name: "S", supportEmail: "a@b.co", abn: "garbage" })).toEqual([]);
    expect(L.abnWarning("garbage")).toMatch(/check-digit/);
    expect(L.abnWarning("51 824 753 556")).toBe("");
    expect(L.marketsProblems({ allowedCountries: [], defaultCurrency: "USD" }).length).toBe(1);
    expect(L.marketsProblems({ allowedCountries: ["NZ"], defaultCurrency: "USD" })).toEqual([]);
  });
  it("validates email templates", () => {
    expect(L.emailsProblems({ order_confirmation: { subject: "S", body: "B" } })).toEqual([]);
    expect(L.emailsProblems({ order_confirmation: { subject: "", body: "B" } }).length).toBe(1);
    expect(L.emailsProblems({ order_confirmation: { subject: "S", body: "[TODO] B" } }).join()).toMatch(/unconfirmed/);
  });
  it("lists regions by name from Intl, with search", () => {
    const r = L.regionOptions("en");
    expect(r.length).toBeGreaterThan(200);
    expect(r.length).toBeLessThan(260);
    const nz = r.find((x: { code: string }) => x.code === "N" + "Z");
    expect(nz?.name).toBe("New Zealand");
    expect(L.filterRegions(r, "zealand").map((x: { code: string }) => x.code)).toContain("N" + "Z");
    expect(L.filterRegions(r, "").length).toBe(r.length);
    expect(r.find((x: { code: string }) => x.code === "EU")).toBeUndefined();
  });
});

describe("csv", () => {
  it("quotes cells and neutralises formulas", () => {
    expect(L.csvCell('a,"b"')).toBe('"a,""b"""');
    expect(L.csvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(L.csvCell(null)).toBe("");
    expect(L.toCsv([{ label: "Email", key: "e" }], [{ e: "x@y.z" }])).toBe("Email\r\nx@y.z\r\n");
  });
});

describe("audit diff", () => {
  it("reads before/after objects", () => {
    const rows = L.diffRows({ before: { title: "A", published: false }, after: { title: "B", published: false } });
    expect(rows).toEqual([{ path: "title", before: "A", after: "B", kind: "changed" }]);
  });
  it("reads from/to maps and flat snapshots", () => {
    expect(L.diffRows({ name: { from: "a", to: "b" } })[0]).toMatchObject({ path: "name", before: "a", after: "b", kind: "changed" });
    expect(L.diffRows({ slug: "x", nested: { k: 1 } }).map((r: { path: string }) => r.path)).toEqual(["slug", "nested.k"]);
    expect(L.diffRows(null)).toEqual([]);
  });
  it("detects added and removed keys and masks secrets", () => {
    const rows = L.diffRows({ before: { a: 1 }, after: { b: 2, apiKey: "sk_live" } });
    expect(rows.find((r: { path: string }) => r.path === "a")?.kind).toBe("removed");
    expect(rows.find((r: { path: string }) => r.path === "b")?.kind).toBe("added");
    expect(rows.find((r: { path: string }) => r.path === "apiKey")?.after).toBe("••••");
  });
  it("shows values readably", () => { expect(L.showValue(null)).toBe("(empty)"); expect(L.showValue("")).toBe("(empty)"); expect(L.showValue(3)).toBe("3"); });
});

describe("page layouts (product and category pages)", () => {
  const prod = [L.newPageSection("p_about"), L.newPageSection("p_specs"), L.newPageSection("p_questions"), L.newPageSection("p_related")];

  it("offers the right section types per page, never the grid", () => {
    expect(L.PAGE_ADD_ORDER.product).toEqual(expect.arrayContaining(["p_about", "p_specs", "p_questions", "p_related", "header", "text", "feature", "email_signup", "faq", "delivery_steps"]));
    expect(L.PAGE_ADD_ORDER.collection).toEqual(["header", "text", "feature", "email_signup", "faq", "delivery_steps"]);
  });
  it("gives new sections the wording the storefront uses today", () => {
    expect(L.defaultPageSectionData("p_specs")).toMatchObject({ title: "Specifications", display: "table", open: false });
    expect(L.defaultPageSectionData("p_related")).toMatchObject({ title: "Pairs well with", source: "product", slugs: [] });
    expect(L.defaultPageSectionData("c_products")).toMatchObject({ kicker: "", emptyTitle: "Nothing here yet", showSignup: true });
    expect(L.PAGE_TYPES.p_feature_block).toBeUndefined();
  });
  it("describes sections for the list", () => {
    expect(L.describePageSection({ type: "p_specs", data: { display: "accordion", open: false } })).toBe("Accordion, closed");
  });
  it("validates a product layout", () => {
    expect(L.pageLayoutProblems("product", prod)).toEqual([]);
    expect(L.pageLayoutProblems("product", [L.newPageSection("p_related", { source: "slugs" })]).join()).toMatch(/pick at least one/);
    expect(L.pageLayoutProblems("product", [L.newPageSection("text", { body: "Ships in [CONFIRM] days" })]).join()).toMatch(/unconfirmed/i);
  });
  it("needs exactly one grid on a category page", () => {
    expect(L.pageLayoutProblems("collection", [L.newPageSection("c_products")])).toEqual([]);
    expect(L.pageLayoutProblems("collection", [L.newPageSection("text", { body: "x" })]).join()).toMatch(/Products section/);
  });
  it("ignores hidden sections when validating, and cleans before sending", () => {
    const hidden = { ...L.newPageSection("p_related", { source: "slugs" }), enabled: false };
    expect(L.pageLayoutProblems("product", [hidden])).toEqual([]);
    expect(L.cleanPageSection(L.newPageSection("p_related", { source: "product", slugs: ["x"] })).data.slugs).toEqual([]);
    expect(L.cleanPageSection(L.newPageSection("p_specs", { display: "table", open: true })).data.open).toBe(false);
    expect(L.normPageSections([{ id: "a", type: "p_about", data: { title: "Hi" } }])[0]).toMatchObject({ enabled: true, data: { kicker: "", title: "Hi" } });
  });
});

describe("policy copy: the delivery footnote is optional", () => {
  const ok = { dispatch: "Dispatches in 1-3 days.", deliveryFootnote: "", warranty: "12 months.", returns: "Faulty items only.", shipping: "Shipping included" };
  it("allows an empty footnote when the dispatch text has no asterisk", () => expect(L.policyProblems(ok)).toEqual([]));
  it("still needs the other fields", () => expect(L.policyProblems({ ...ok, warranty: "" }).join()).toMatch(/Warranty is required/));
  it("flags a dangling asterisk, because it would promise a qualification that is not shown", () => {
    expect(L.policyProblems({ ...ok, dispatch: "Arrives in 7-28 days*" }).join()).toMatch(/\* but there is no delivery footnote/);
    expect(L.policyProblems({ ...ok, dispatch: "Arrives in 7-28 days*", deliveryFootnote: "*Business days." })).toEqual([]);
  });
});

describe("feature block layouts (admin)", () => {
  const pic = { r2Key: "media/p.webp", externalUrl: null, alt: "A handheld" };
  const mk = (data: Record<string, unknown>) => ({ ...L.newSection("feature"), data: { ...L.defaultSectionData("feature"), ...data } });
  const problems = (data: Record<string, unknown>) => L.sectionProblems(mk(data));

  it("derives the layout for sections saved before layouts existed", () => {
    expect(L.featureLayout({ youtubeId: "dQw4w9WgXcQ" })).toBe("band");
    expect(L.featureLayout({ items: [{ title: "x" }] })).toBe("cards");
    expect(L.featureLayout({ layout: "media_right" })).toBe("media_right");
    expect(L.featureLayout({ layout: "nonsense" })).toBe("media_left");
    expect(L.featureLayout({ layout: null, items: [] })).toBe("media_left");
  });
  it("offers the five layouts and starts a new block as media left on a cream ground", () => {
    expect(L.FEATURE_LAYOUTS.map((x: { value: string }) => x.value)).toEqual(["band", "media_left", "media_right", "text", "cards"]);
    expect(L.defaultSectionData("feature")).toMatchObject({ layout: "media_left", tone: "cream", mediaWidth: "half", mobileOrder: "media_first" });
  });
  it("needs the right things for each layout", () => {
    expect(problems({ layout: "band" }).join()).toMatch(/a picture, a video from the media library, or a YouTube video/);
    expect(problems({ layout: "band", youtubeId: "dQw4w9WgXcQ" }).join()).toMatch(/needs a poster/);
    expect(problems({ layout: "band", youtubeId: "dQw4w9WgXcQ", poster: { ...pic, alt: "" } })).toEqual([]);
    expect(problems({ layout: "band", poster: pic })).toEqual([]);
    expect(problems({ layout: "media_left", title: "T" }).join()).toMatch(/add a picture/);
    expect(problems({ layout: "media_right", poster: pic })).toHaveLength(1);
    expect(problems({ layout: "media_right", poster: pic, title: "T" })).toEqual([]);
    expect(problems({ layout: "text" }).join()).toMatch(/title or some text/);
    expect(problems({ layout: "text", bodyHtml: "<p>Hi</p>" })).toEqual([]);
    expect(problems({ layout: "cards" }).join()).toMatch(/title or some cards/);
    expect(problems({ layout: "cards", title: "WHO", items: [{ title: "A", body: "" }] })).toEqual([]);
  });
  it("needs alt text on a picture, but not on a video poster", () => {
    expect(problems({ layout: "media_left", title: "T", poster: { ...pic, alt: "" } }).join()).toMatch(/alt text/);
    expect(problems({ layout: "media_left", title: "T", youtubeId: "dQw4w9WgXcQ", poster: { ...pic, alt: "" } })).toEqual([]);
  });
  it("checks the button and refuses unconfirmed text", () => {
    expect(problems({ layout: "text", title: "T", cta: { label: "Go", url: "" } }).length).toBeGreaterThan(0);
    expect(problems({ layout: "text", bodyHtml: "<p>Ships in [CONFIRM] days</p>" }).join()).toMatch(/unconfirmed/i);
  });
  it("cleans values before sending", () => {
    const c = L.cleanSection(mk({ layout: "weird", tone: "pink", mediaWidth: "huge", mobileOrder: "other", bodyHtml: "  <p>x</p> ", cta: { label: "", url: "" }, poster: pic })).data;
    expect(c).toMatchObject({ layout: null, tone: "cream", mediaWidth: null, mobileOrder: null, bodyHtml: "<p>x</p>", cta: null });
    expect(L.cleanSection(mk({ layout: "media_right", mediaWidth: "wide", mobileOrder: "text_first" })).data).toMatchObject({ layout: "media_right", mediaWidth: "wide", mobileOrder: "text_first" });
  });
  it("accepts a media-library video without a poster, and still needs a poster for YouTube", () => {
    const file = { r2Key: "media/2026/12/clip.mp4", externalUrl: null, alt: "" };
    expect(problems({ layout: "band", videoFile: file })).toEqual([]);
    expect(problems({ layout: "media_left", title: "T", videoFile: file })).toEqual([]);
    expect(problems({ layout: "media_left", title: "T", videoFile: file, autoplay: true })).toEqual([]);
    expect(problems({ layout: "media_left", title: "T", youtubeId: "dQw4w9WgXcQ" }).join()).toMatch(/add a picture or a video/);
    expect(L.featureLayout({ videoFile: file })).toBe("band");
  });
  it("a library video replaces a YouTube link, autoplay needs a library video, and dots are a plain on/off", () => {
    const file = { r2Key: "media/2026/12/clip.mp4", externalUrl: "https://x.test/a.mp4", alt: "junk" };
    const both = L.cleanSection(mk({ layout: "media_left", videoFile: file, youtubeId: "dQw4w9WgXcQ", videoUrl: "https://youtu.be/dQw4w9WgXcQ", autoplay: true, dots: true })).data;
    expect(both).toMatchObject({ videoFile: { r2Key: "media/2026/12/clip.mp4", externalUrl: null, alt: "" }, youtubeId: null, videoUrl: null, autoplay: true, dots: true });
    const noFile = L.cleanSection(mk({ layout: "media_left", videoFile: { r2Key: null, externalUrl: "https://x.test/a.mp4", alt: "" }, autoplay: true, dots: "yes" })).data;
    expect(noFile).toMatchObject({ videoFile: null, autoplay: false, dots: false });
    expect(L.defaultSectionData("feature")).toMatchObject({ videoFile: null, autoplay: false, dots: false, borders: true });
    expect(L.cleanSection(mk({ layout: "text", title: "T", borders: false })).data.borders).toBe(false);
    expect(L.cleanSection(mk({ layout: "text", title: "T" })).data.borders).toBe(true);
    expect(L.cleanSection(mk({ layout: "text", title: "T", borders: "no" })).data.borders).toBe(true);
  });
  it("media shape: automatic is saved as nothing, a real shape is kept", () => {
    expect(L.defaultSectionData("feature")).toMatchObject({ mediaShape: "auto" });
    expect(L.cleanSection(mk({ layout: "media_left", mediaShape: "auto" })).data.mediaShape).toBeNull();
    expect(L.cleanSection(mk({ layout: "media_left", mediaShape: "diagonal" })).data.mediaShape).toBeNull();
    for (const s of ["wide", "standard", "square", "tall"]) expect(L.cleanSection(mk({ layout: "media_left", mediaShape: s })).data.mediaShape).toBe(s);
    expect(L.FEATURE_SHAPES.map((x: { value: string }) => x.value)).toEqual(["auto", "wide", "standard", "square", "tall"]);
  });
  it("media frame, corners and spacing: automatic and standard are saved as nothing, real choices are kept", () => {
    expect(L.defaultSectionData("feature")).toMatchObject({ mediaFrame: "auto", mediaCorners: "round", paddingTop: "standard", paddingBottom: "standard" });
    const none = L.cleanSection(mk({ layout: "media_left", mediaFrame: "auto", mediaCorners: "round", paddingTop: "standard", paddingBottom: "standard" })).data;
    expect(none).toMatchObject({ mediaFrame: null, mediaCorners: null, paddingTop: null, paddingBottom: null });
    const junk = L.cleanSection(mk({ layout: "media_left", mediaFrame: "glow", mediaCorners: "pill", paddingTop: "huge", paddingBottom: 5 })).data;
    expect(junk).toMatchObject({ mediaFrame: null, mediaCorners: null, paddingTop: null, paddingBottom: null });
    for (const f of ["sticker", "small", "red", "outline", "none"]) expect(L.cleanSection(mk({ layout: "media_left", mediaFrame: f })).data.mediaFrame).toBe(f);
    for (const c of ["small", "square"]) expect(L.cleanSection(mk({ layout: "media_left", mediaCorners: c })).data.mediaCorners).toBe(c);
    expect(L.cleanSection(mk({ layout: "text", title: "T", paddingTop: "none", paddingBottom: "large" })).data).toMatchObject({ paddingTop: "none", paddingBottom: "large" });
    expect(L.FEATURE_FRAMES.map((x: { value: string }) => x.value)).toEqual(["auto", "sticker", "small", "red", "outline", "none"]);
    expect(L.FEATURE_SPACES.map((x: { value: string }) => x.value)).toEqual(["standard", "none", "small", "large"]);
  });
  it("describes the block for the section list", () => {
    expect(L.describeSection(mk({ layout: "media_right", title: "Built to last" }))).toBe("Media right: Built to last");
    expect(L.describeSection(mk({ layout: "band" }))).toBe("Full-width band");
  });
});

describe("header block and section widths (admin)", () => {
  const hdr = (data: Record<string, unknown>) => ({ ...L.newSection("header"), data: { ...L.defaultSectionData("header"), ...data } });
  it("is a section type on Home and on product and category pages", () => {
    expect(L.SECTION_TYPES.header.label).toBe("Header");
    expect(L.GENERIC_PAGE_TYPES[0]).toBe("header");
    expect(L.defaultSectionData("header")).toEqual({ kicker: "", title: "", bodyHtml: "", width: "reading" });
  });
  it("needs something to show, and refuses unconfirmed text", () => {
    expect(L.sectionProblems(hdr({})).join()).toMatch(/add a title or some text/);
    expect(L.sectionProblems(hdr({ title: "Specs" }))).toEqual([]);
    expect(L.sectionProblems(hdr({ bodyHtml: "<p>Only words</p>" }))).toEqual([]);
    expect(L.sectionProblems(hdr({ title: "Ships in [CONFIRM] days" })).join()).toMatch(/unconfirmed/i);
  });
  it("cleans the width and the text, and describes itself", () => {
    expect(L.cleanSection(hdr({ title: "T", width: "full", bodyHtml: " <p>x</p> " })).data).toMatchObject({ width: "full", bodyHtml: "<p>x</p>" });
    expect(L.cleanSection(hdr({ title: "T", width: "huge" })).data.width).toBe("reading");
    expect(L.describeSection(hdr({ title: "Why it rules" }))).toBe("Why it rules");
  });
  it("About this product and Specifications can be full width; reading width is the default", () => {
    expect(L.defaultPageSectionData("p_about")).toMatchObject({ width: "reading" });
    expect(L.defaultPageSectionData("p_specs")).toMatchObject({ width: "reading" });
    const about = { ...L.newPageSection("p_about"), data: { ...L.defaultPageSectionData("p_about"), width: "full" } };
    expect(L.cleanPageSection(about).data.width).toBe("full");
    expect(L.cleanPageSection({ ...about, data: { ...about.data, width: "weird" } }).data.width).toBe("reading");
    expect(L.cleanPageSection({ ...L.newPageSection("p_specs"), data: { ...L.defaultPageSectionData("p_specs"), width: "full" } }).data.width).toBe("full");
    expect(L.describePageSection({ ...L.newPageSection("p_specs"), data: { ...L.defaultPageSectionData("p_specs"), width: "full" } })).toBe("Table, full width");
    expect(L.describePageSection(about)).toBe("About this product (full width)");
  });
});

describe("cross-screen links", () => {
  it("maps each use of a media file to the screen that edits it", () => {
    expect(L.mediaUsageHref({ type: "product", id: "prd_1", title: "GO MAX" })).toBe("#/products/prd_1");
    expect(L.mediaUsageHref({ type: "product", id: "prd_1", title: "GO MAX: page layout" })).toBe("#/products/prd_1?sec=layout");
    expect(L.mediaUsageHref({ type: "collection", id: "col_1", title: "Loot: page layout" })).toBe("#/store/design?page=category&item=col_1");
    expect(L.mediaUsageHref({ type: "collection", id: "col_1", title: "Loot" })).toBeNull();
    expect(L.mediaUsageHref({ type: "brand", id: "1", title: "Store logo" })).toBe("#/settings/store");
    expect(L.mediaUsageHref({ type: "content", id: "trust_strip", title: "Content: trust_strip" })).toBe("#/store/design?page=everywhere&at=trust-strip");
    expect(L.mediaUsageHref({ type: "content", id: "something_new", title: "x" })).toBe("#/store/design");
    expect(L.mediaUsageHref({ type: "page", id: "pg 1", title: "About" })).toBe("#/store/pages?page=pg%201");
    expect(L.mediaUsageHref({ type: "unknown", id: "1", title: "x" })).toBeNull();
  });
  it("links an inbox order reference only when it looks like an order number", () => {
    for (const t of ["RM-1003", "rm1003", "#1003", "1003", " 1003 "]) expect(L.looksLikeOrderRef(t), t).toBe(true);
    for (const t of ["", "my order from last week", "order 1003 please", "1003 1004", "12345678901", null, undefined]) expect(L.looksLikeOrderRef(t as never), String(t)).toBe(false);
  });
});


// @ts-expect-error plain JS module
import { loadClip, makeClip, parseClip, pasteProblem, saveClip } from "../public/js/lib/section-clipboard.js";

describe("block clipboard", () => {
  const feature = { id: "sec_aaa", type: "feature", enabled: false, data: { title: "Big", cta: { label: "Go", href: "/x" }, poster: { r2Key: "k1", externalUrl: null, alt: "a" } } };
  it("copies an exact deep snapshot, not a reference", () => {
    const c = makeClip(feature, "GO MAX");
    expect(c).toMatchObject({ type: "feature", enabled: false, from: "GO MAX", data: feature.data });
    feature.data.title = "Changed";
    expect(c.data.title).toBe("Big");
    feature.data.title = "Big";
  });
  it("never carries the source id", () => {
    expect(JSON.stringify(makeClip(feature))).not.toContain("sec_aaa");
  });
  it("parses only well-formed clips", () => {
    expect(parseClip(JSON.stringify(makeClip(feature)))?.type).toBe("feature");
    expect(parseClip("not json")).toBeNull();
    expect(parseClip({ v: 2, type: "feature", data: {} })).toBeNull();
    expect(parseClip({ v: 1, type: "feature", data: [] })).toBeNull();
    expect(parseClip(null)).toBeNull();
  });
  it("keeps the latest clip in memory when storage is unavailable", () => {
    saveClip(makeClip(feature, "p1"));
    expect(loadClip()?.from).toBe("p1");
  });
  it("explains why a block can't be pasted", () => {
    const c = makeClip({ type: "hero", data: {} });
    expect(pasteProblem(c, ["feature", "text"], "Hero", "a product page")).toBe("Hero blocks can't go on a product page.");
    expect(pasteProblem(c, ["hero"], "Hero", "the homepage")).toBeNull();
    expect(pasteProblem(null, ["hero"], "", "x")).toMatch(/Nothing is copied/);
  });
});
