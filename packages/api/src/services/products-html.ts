// Allow-list HTML sanitiser for the short rich-text fields the admin edits (product description, FAQ and in-the-box bodies,
// feature block item text, collection description). The theme inserts these strings raw, so everything unknown is removed
// here, on write. No DOM exists in a Worker, so this is a small tokenizer: tags outside the allow-list are dropped (their
// text is kept, except for script-like containers whose content is dropped too), attributes are dropped except `href` on
// links, and stray `<` and `&` are escaped. Unclosed tags are closed at the end so a stray `<a>` cannot swallow the page.

const ALLOWED = new Set(["p", "br", "strong", "b", "em", "i", "u", "s", "ul", "ol", "li", "a", "h2", "h3", "h4", "blockquote", "code", "pre", "hr"]);
const VOID = new Set(["br", "hr"]);
const DROP_WITH_CONTENT = /<(script|style|iframe|object|embed|noscript|template|svg|math|form|textarea|select|button)\b[\s\S]*?<\/\1\s*>/gi;
const ATTRS = String.raw`(?:\s+[a-zA-Z_:][-\w:.]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>\x60]+))?)*`;
const TAG = new RegExp(String.raw`^<(\/?)([a-zA-Z][a-zA-Z0-9]*)(${ATTRS})\s*(\/?)>`);
const HREF = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", colon: ":", tab: "\t", newline: "\n", nbsp: " " };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);?/gi, (m, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return NAMED[body.toLowerCase()] ?? m;
  });
}

/** Returns a safe href, or null. Allowed: http(s), mailto, a path starting with a single `/`, or `#anchor`. */
export function safeHref(raw: string): string | null {
  // Browsers ignore control characters and whitespace inside a scheme, so remove them before looking at it.
  const cleaned = decodeEntities(raw).replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]/g, "");
  if (cleaned === "" || cleaned.length > 2000) return null;
  const lower = cleaned.toLowerCase();
  if (lower.startsWith("https://") || lower.startsWith("http://") || lower.startsWith("mailto:") || lower.startsWith("#")) return cleaned;
  if (cleaned.startsWith("/") && !cleaned.startsWith("//") && !cleaned.startsWith("/\\")) return cleaned;
  return null;
}

const escText = (s: string): string => s.replace(/&(?!(?:#[0-9]+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);)/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (s: string): string => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function sanitizeHtml(input: string): string {
  let src = input.replace(/<!--[\s\S]*?-->/g, "").replace(DROP_WITH_CONTENT, "");
  // An unterminated script-like container: drop from the opening tag to the end.
  src = src.replace(/<(script|style|iframe|object|embed|noscript|template|svg|math|form|textarea|select|button)\b[\s\S]*$/i, "");
  let out = "";
  const stack: string[] = [];
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt === -1) {
      out += escText(src.slice(i));
      break;
    }
    out += escText(src.slice(i, lt));
    const m = TAG.exec(src.slice(lt, lt + 4000));
    if (!m) {
      out += "&lt;";
      i = lt + 1;
      continue;
    }
    i = lt + m[0].length;
    const closing = m[1] === "/";
    const name = m[2]!.toLowerCase();
    if (!ALLOWED.has(name)) continue;
    if (closing) {
      const at = stack.lastIndexOf(name);
      if (at === -1) continue;
      while (stack.length > at) out += `</${stack.pop()}>`;
      continue;
    }
    if (name === "a") {
      const hm = HREF.exec(m[3] ?? "");
      const href = hm ? safeHref(hm[1] ?? hm[2] ?? hm[3] ?? "") : null;
      if (href === null) continue; // an anchor without a safe link is just its text
      out += `<a href="${escAttr(href)}" rel="noopener noreferrer"${/^https?:/i.test(href) ? ' target="_blank"' : ""}>`;
      stack.push("a");
      continue;
    }
    if (VOID.has(name)) {
      out += `<${name}>`;
      continue;
    }
    out += `<${name}>`;
    stack.push(name);
  }
  while (stack.length > 0) out += `</${stack.pop()}>`;
  return out.trim();
}
