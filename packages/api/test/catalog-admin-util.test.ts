import { describe, expect, it } from "vitest";
import { encodeCursor, decodeCursor, hasMarker, parseYouTubeId, slugify } from "../src/services/products-common.ts";
import { safeHref, sanitizeHtml } from "../src/services/products-html.ts";

describe("sanitizeHtml", () => {
  it("keeps the allow-listed markup", () => {
    expect(sanitizeHtml("<p>Hi <strong>there</strong> <em>x</em></p><ul><li>a</li></ul><h2>T</h2><br><hr>")).toBe("<p>Hi <strong>there</strong> <em>x</em></p><ul><li>a</li></ul><h2>T</h2><br><hr>");
  });
  it("removes scripts, styles, iframes, forms (with their content), comments and event handlers", () => {
    expect(sanitizeHtml('<p onclick="x()" style="color:red">a</p><script>alert(1)</script><style>p{}</style><iframe src="//e"></iframe><!-- c --><form><input></form>')).toBe("<p>a</p>");
    expect(sanitizeHtml("<p>a</p><script>never closed")).toBe("<p>a</p>");
    expect(sanitizeHtml('<img src=x onerror=alert(1)><svg onload=alert(1)></svg>')).toBe("");
  });
  it("only keeps safe links and forces rel (and target for external links)", () => {
    expect(sanitizeHtml('<a href="https://e.com/x?a=1&b=2">x</a>')).toBe('<a href="https://e.com/x?a=1&amp;b=2" rel="noopener noreferrer" target="_blank">x</a>');
    expect(sanitizeHtml('<a href="/products/x">x</a>')).toBe('<a href="/products/x" rel="noopener noreferrer">x</a>');
    for (const bad of ["javascript:alert(1)", " JaVa\tScRiPt:alert(1)", "java&#115;cript:alert(1)", "&#x6A;avascript:alert(1)", "data:text/html,x", "vbscript:x", "//evil.com", "/\\evil.com", ""]) {
      expect(sanitizeHtml(`<a href="${bad}">t</a>`), bad).toBe("t");
    }
    expect(safeHref("mailto:a@b.c")).toBe("mailto:a@b.c");
    expect(safeHref("#top")).toBe("#top");
  });
  it("escapes stray < and & and closes unclosed tags", () => {
    expect(sanitizeHtml("1 < 2 & 3 > 2")).toBe("1 &lt; 2 &amp; 3 &gt; 2");
    expect(sanitizeHtml("<p>open <b>bold")).toBe("<p>open <b>bold</b></p>");
    expect(sanitizeHtml("</p>stray")).toBe("stray");
    expect(sanitizeHtml("<p>&amp; &copy;</p>")).toBe("<p>&amp; &copy;</p>");
  });
  it("is idempotent", () => {
    const once = sanitizeHtml('<p>a <a href="https://e.com">b</a> <script>x</script></p>');
    expect(sanitizeHtml(once)).toBe(once);
  });
  it("keeps the unconfirmed-claim marker text visible to the guard", () => {
    expect(hasMarker(sanitizeHtml("<p>[CONFIRM: size]</p>"))).toBe(true);
  });
});

describe("parseYouTubeId", () => {
  it("parses common forms and rejects the rest", () => {
    expect(parseYouTubeId("dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(parseYouTubeId("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=x")).toBe("dQw4w9WgXcQ");
    expect(parseYouTubeId("https://youtu.be/dQw4w9WgXcQ?si=abc")).toBe("dQw4w9WgXcQ");
    expect(parseYouTubeId("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(parseYouTubeId("https://www.youtube.com/live/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(parseYouTubeId("https://notyoutube.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(parseYouTubeId("https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(parseYouTubeId("javascript:alert(1)")).toBeNull();
    expect(parseYouTubeId("https://www.youtube.com/watch?v=tooShort")).toBeNull();
    expect(parseYouTubeId("")).toBeNull();
  });
});

describe("helpers", () => {
  it("slugifies", () => {
    expect(slugify("Retro Gear & More!")).toBe("retro-gear-and-more");
    expect(slugify("  Ünïcode Café ")).toBe("unicode-cafe");
    expect(slugify("!!!")).toBe("item");
  });
  it("round-trips cursors and rejects junk", () => {
    expect(decodeCursor(encodeCursor(["2026-01-01 00:00:00", 42, null]))).toEqual(["2026-01-01 00:00:00", 42, null]);
    expect(decodeCursor(undefined)).toBeNull();
    expect(() => decodeCursor("%%%")).toThrow();
    expect(() => decodeCursor(btoa('{"a":1}'))).toThrow();
  });
});
