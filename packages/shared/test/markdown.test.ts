import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/index.ts";

describe("renderMarkdown: structure", () => {
  it("renders headings with the page title as h1 (# becomes h2)", () => {
    expect(renderMarkdown("# One\n## Two\n### Three")).toBe("<h2>One</h2>\n<h3>Two</h3>\n<h4>Three</h4>");
    expect(renderMarkdown("# One", { baseHeading: 1 })).toBe("<h1>One</h1>");
    expect(renderMarkdown("###### Deep")).toBe("<h6>Deep</h6>");
  });

  it("renders paragraphs, soft breaks and hard breaks", () => {
    expect(renderMarkdown("one\ntwo\n\nthree")).toBe("<p>one\ntwo</p>\n<p>three</p>");
    expect(renderMarkdown("one  \ntwo")).toBe("<p>one<br>\ntwo</p>");
    expect(renderMarkdown("one\\\ntwo")).toBe("<p>one<br>\ntwo</p>");
  });

  it("renders emphasis, code and links", () => {
    const html = renderMarkdown("**bold** and __bold2__, *it* and _it2_, `a<b` and [mail](mailto:a@example.com), [site](https://example.com/x?a=1&b=2), [rel](/policies/returns)");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<strong>bold2</strong>");
    expect(html).toContain("<em>it</em>");
    expect(html).toContain("<em>it2</em>");
    expect(html).toContain("<code>a&lt;b</code>");
    expect(html).toContain('<a href="mailto:a@example.com">mail</a>');
    expect(html).toContain('<a href="https://example.com/x?a=1&amp;b=2" rel="noopener noreferrer">site</a>');
    expect(html).toContain('<a href="/policies/returns">rel</a>');
  });

  it("does not format inside code spans and does not treat snake_case as emphasis", () => {
    expect(renderMarkdown("`**no**` snake_case_name")).toBe("<p><code>**no**</code> snake_case_name</p>");
  });

  it("renders lists, ordered lists and nesting", () => {
    expect(renderMarkdown("- a\n- b\n\n1. x\n2. y")).toBe("<ul><li>a</li><li>b</li></ul>\n<ol><li>x</li><li>y</li></ol>");
    const nested = renderMarkdown("- a\n  - a1\n  - a2\n- b");
    expect(nested).toBe("<ul><li>a<ul><li>a1</li><li>a2</li></ul></li><li>b</li></ul>");
  });

  it("renders blockquotes, rules and fenced code (escaped)", () => {
    expect(renderMarkdown("> quoted *text*")).toBe("<blockquote><p>quoted <em>text</em></p></blockquote>");
    expect(renderMarkdown("---")).toBe("<hr>");
    expect(renderMarkdown("```\n<b>x</b>\n```")).toBe("<pre><code>&lt;b&gt;x&lt;/b&gt;</code></pre>");
  });

  it("renders pipe tables with alignment", () => {
    const html = renderMarkdown("| Item | Days |\n|:--|--:|\n| Dispatch | 1-3 |\n| Arrive | 7-28 |");
    expect(html).toContain("<table><thead><tr><th style=\"text-align:left\">Item</th><th style=\"text-align:right\">Days</th></tr></thead>");
    expect(html).toContain("<td style=\"text-align:left\">Dispatch</td><td style=\"text-align:right\">1-3</td>");
  });

  it("handles empty and odd input without throwing", () => {
    expect(renderMarkdown("")).toBe("");
    expect(renderMarkdown("   \n\n  ")).toBe("");
    expect(() => renderMarkdown("\u0000**\n`\n[](\n|\n---|\n> > > > > > >")).not.toThrow();
    expect(renderMarkdown(undefined as unknown as string)).toBe("");
  });

  it("caps very deep nesting", () => {
    const deep = Array.from({ length: 30 }, (_v, i) => `${"  ".repeat(i)}- level ${i}`).join("\n");
    expect(() => renderMarkdown(deep)).not.toThrow();
    expect(renderMarkdown(">".repeat(40) + " x")).toBeTypeOf("string");
  });
});

describe("renderMarkdown: XSS", () => {
  const dangerous = [
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    '<a href="javascript:alert(1)">x</a>',
    "<iframe src=//evil></iframe>",
    "<svg onload=alert(1)>",
    "<style>*{display:none}</style>",
  ];
  for (const input of dangerous) {
    it(`escapes raw html: ${input}`, () => {
      const html = renderMarkdown(input);
      expect(html).not.toMatch(/<(script|img|iframe|svg|style|a )/i);
      expect(html).toContain("&lt;");
    });
  }

  const badLinks = [
    "[x](javascript:alert(1))",
    "[x](JaVaScRiPt:alert(1))",
    "[x]( javascript:alert(1))",
    "[x](java\tscript:alert(1))",
    "[x](data:text/html;base64,PHNjcmlwdD4=)",
    "[x](vbscript:msgbox(1))",
    "[x](//evil.example/path)",
    "[x](\\\\evil.example)",
    "[x](file:///etc/passwd)",
    "[x](ftp://example.com)",
    "[x](just-a-word)",
    "[x](https://a.example/ onclick=alert(1))",
  ];
  for (const input of badLinks) {
    it(`refuses the link: ${JSON.stringify(input)}`, () => {
      const html = renderMarkdown(input);
      expect(html).not.toContain("<a ");
      expect(html).not.toMatch(/href=/i);
    });
  }

  it("cannot break out of the href or title attribute", () => {
    const attrNames = (html: string): string[] => [...html.matchAll(/<a\s([^>]*)>/g)].flatMap((m) => [...m[1]!.matchAll(/([a-z-]+)="[^"]*"/g)].map((x) => x[1]!));
    const one = renderMarkdown('[x](https://example.com/"onmouseover="alert(1))');
    const two = renderMarkdown('[x](https://example.com "t\\" onclick=alert(1) x=\\"")');
    for (const html of [one, two]) {
      for (const name of attrNames(html)) expect(["href", "title", "rel"]).toContain(name);
      expect(html).not.toMatch(/<a\s[^>]*[^=]"\s*on\w+=/);
    }
  });

  it("does not allow images (rendered as text)", () => {
    const html = renderMarkdown("![x](https://example.com/a.png)");
    expect(html).not.toContain("<img");
    expect(html).toContain("![x]");
  });

  it("escapes entities that could decode to markup", () => {
    const html = renderMarkdown("&lt;script&gt; &#60;script&#62;");
    expect(html).toBe("<p>&amp;lt;script&amp;gt; &amp;#60;script&amp;#62;</p>");
  });

  it("only ever emits the allowed tags", () => {
    const html = renderMarkdown("# h\n\n> q\n\n- a\n\n1. b\n\n| a | b |\n|--|--|\n| 1 | 2 |\n\n```\ncode\n```\n\n**b** *i* `c` [l](https://example.com) <b>raw</b>\n\n---");
    const tags = new Set([...html.matchAll(/<\/?([a-z0-9]+)/gi)].map((m) => m[1]!.toLowerCase()));
    const allowed = new Set(["h2", "blockquote", "p", "ul", "ol", "li", "table", "thead", "tbody", "tr", "th", "td", "pre", "code", "strong", "em", "a", "hr", "br"]);
    for (const t of tags) expect(allowed.has(t), `unexpected tag <${t}>`).toBe(true);
  });
});
