import { describe, expect, it } from "vitest";
import { renderMarkdown as serverRender } from "../../../shared/src/markdown.ts";
// @ts-expect-error plain JS module shared with the browser
import { findPlaceholders, isSafeMarkdownUrl, renderMarkdown } from "../public/js/lib/markdown-preview.js";

describe("markdown preview mirrors the server renderer", () => {
  const samples = [
    "# Title\n\nA paragraph with **bold**, *italic* and `code`.\nSecond line.",
    "- one\n- two\n  - nested\n\n1. a\n2. b",
    "> quote\n\n---\n\n```\ncode <b>\n```",
    "| a | b |\n|---|--:|\n| 1 | 2 |",
    "[ok](https://example.com) [site](/policies/returns) [mail](mailto:a@b.co) [bad](javascript:alert(1))",
    "Line one  \nline two\\\nline three",
    "<script>alert(1)</script> & \"quotes\"",
  ];
  for (const md of samples) it(`gives the same HTML for: ${md.slice(0, 24).replace(/\n/g, " ")}`, () => expect(renderMarkdown(md)).toBe(serverRender(md)));
  it("honours baseHeading like the server", () => expect(renderMarkdown("# H", { baseHeading: 1 })).toBe(serverRender("# H", { baseHeading: 1 })));
});

describe("markdown preview safety", () => {
  it("escapes raw html", () => {
    const out = renderMarkdown('<img src=x onerror=alert(1)><script>x</script>');
    expect(out).not.toMatch(/<img|<script/);
    expect(out).toContain("&lt;script&gt;");
  });
  it("only links to safe urls", () => {
    expect(renderMarkdown("[x](javascript:alert(1))")).not.toContain("<a ");
    expect(renderMarkdown("[x](data:text/html,hi)")).not.toContain("<a ");
    expect(renderMarkdown("[x](//evil.test)")).not.toContain("<a ");
    expect(renderMarkdown("[x](https://a.test)")).toContain('href="https://a.test"');
    expect(isSafeMarkdownUrl("/pages/about")).toBe(true);
    expect(isSafeMarkdownUrl("ftp://x")).toBe(false);
  });
  it("does not render images", () => expect(renderMarkdown("![a](https://x.test/a.png)")).not.toContain("<img"));
  it("never throws on odd input", () => {
    expect(() => renderMarkdown(null as never)).not.toThrow();
    expect(() => renderMarkdown("\u0000[[[((( ***___ ```")).not.toThrow();
  });
});

describe("findPlaceholders", () => {
  it("finds CONFIRM and TODO tokens", () => {
    expect(findPlaceholders("Chipset [CONFIRM WITH SUPPLIER] and [todo: later]")).toHaveLength(2);
    expect(findPlaceholders("All clear")).toEqual([]);
  });
});
