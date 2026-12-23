import { describe, expect, it } from "vitest";
import { esc, formatMoney, headTags, jsonForScript, mediaUrl } from "../src/index.ts";
import type { SiteContext } from "../src/index.ts";

describe("html helpers", () => {
  it("escapes", () => expect(esc(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;"));
  it("formats money", () => {
    expect(formatMoney(2599, "A$")).toBe("A$25.99");
    expect(formatMoney(100000, "$")).toBe("$1,000.00");
    expect(formatMoney(5, "$")).toBe("$0.05");
    expect(formatMoney(-250, "£")).toBe("-£2.50");
  });
  it("neutralises script breakouts in JSON-LD", () => expect(jsonForScript({ a: "</script><!--" })).not.toContain("</script>"));
  it("builds media urls", () => {
    expect(mediaUrl({ mediaBase: "/media" }, { r2Key: "p/a b.webp", externalUrl: null })).toBe("/media/p/a%20b.webp");
    expect(mediaUrl({ mediaBase: "/media" }, { r2Key: null, externalUrl: "javascript:alert(1)" })).toBe("");
    expect(mediaUrl({ mediaBase: "/media" }, null)).toBe("");
  });
  it("emits noindex for previews and JSON-LD", () => {
    const ctx = { store: { name: "S" }, preview: true } as SiteContext;
    const out = headTags(ctx, { title: "T", description: "D", canonicalUrl: "https://x/", jsonLd: [{ "@type": "Thing" }] });
    expect(out).toContain('content="noindex,nofollow"');
    expect(out).toContain("application/ld+json");
  });
});
