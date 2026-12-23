// Pure markdown -> HTML for the admin's page editor preview. No DOM, no dependencies.
// This is a line-for-line port of the server's renderer (packages/shared/src/markdown.ts) so the preview shows what the shop will show:
// headings (# is an h2 because the page title is the h1), paragraphs (a single newline is a space; two trailing spaces or a backslash
// is a line break), bold, italic, inline code, fenced code, links (http, https, mailto or a site path), nested lists, block quotes,
// horizontal rules and pipe tables. Raw HTML and images are shown as plain text.
// Safety: every character is escaped BEFORE any markup is recognised, so the only tags in the output are the ones emitted here.
// If the server renderer changes, change this file with it (packages/api/admin/test/markdown-preview.test.ts compares behaviour).

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
const esc = escapeHtml;

const MAX_INPUT = 200_000;
const MAX_DEPTH = 4;

/** True for a URL a markdown link may use: http(s), mailto or a site path / anchor. Never javascript:, data: or //host. */
export function isSafeMarkdownUrl(raw) {
  const url = String(raw).trim();
  if (url === "" || /[\u0000- \u007f-\u009f]/.test(url)) return false;
  if (url.startsWith("//") || url.includes("\\")) return false;
  if (url.startsWith("/") || url.startsWith("#")) return true;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url);
  if (!scheme) return false;
  const s = scheme[1].toLowerCase();
  return s === "http" || s === "https" || s === "mailto";
}

function inline(text) {
  const codes = [];
  let out = esc(String(text).replace(/\u0000/g, ""));
  out = out.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_m, _t, body) => {
    codes.push(`<code>${body.trim()}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out.replace(/(?<!!)\[([^\]\n]{1,300})\]\(\s*([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?:\s+&quot;([^\n]*?)&quot;)?\s*\)/g, (m, label, url, title) => {
    const plain = url.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    if (!isSafeMarkdownUrl(plain)) return m;
    const external = /^https?:/i.test(plain);
    const attrs = `href="${url}"${title ? ` title="${title}"` : ""}${external ? ' rel="noopener noreferrer"' : ""}`;
    return `<a ${attrs}>${label}</a>`;
  });
  out = out.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(?<![A-Za-z0-9_])__(?=\S)([\s\S]*?\S)__(?![A-Za-z0-9_])/g, "<strong>$1</strong>");
  out = out.replace(/(?<!\*)\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/g, "<em>$1</em>");
  out = out.replace(/(?<![A-Za-z0-9_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![A-Za-z0-9_])/g, "<em>$1</em>");
  out = out.replace(/(?: {2,}|\\)\n/g, "<br>\n");
  return out.replace(/\u0000(\d+)\u0000/g, (_m, i) => codes[Number(i)] ?? "");
}

const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const FENCE = /^ {0,3}(```+|~~~+)\s*([A-Za-z0-9_-]*)\s*$/;
const LIST_ITEM = /^( *)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/;

function splitRow(line) {
  let l = line.trim();
  if (l.startsWith("|")) l = l.slice(1);
  if (l.endsWith("|") && !l.endsWith("\\|")) l = l.slice(0, -1);
  return l.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, "|").trim());
}

function isBlockStart(line, next) {
  return HEADING.test(line) || HR.test(line) || FENCE.test(line) || QUOTE.test(line) || LIST_ITEM.test(line) || (line.includes("|") && next !== undefined && TABLE_SEP.test(next) && next.includes("-"));
}

function blocks(lines, base, depth) {
  const html = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") { i++; continue; }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1];
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(marker[0].repeat(marker.length))) body.push(lines[i++]);
      i++;
      html.push(`<pre><code>${esc(body.join("\n"))}</code></pre>`);
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min(6, heading[1].length + base - 1);
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i++;
      continue;
    }

    if (HR.test(line)) { html.push("<hr>"); i++; continue; }

    if (QUOTE.test(line) && depth < MAX_DEPTH) {
      const inner = [];
      while (i < lines.length && lines[i].trim() !== "" && QUOTE.test(lines[i])) { inner.push(QUOTE.exec(lines[i])[1]); i++; }
      html.push(`<blockquote>${blocks(inner, base, depth + 1)}</blockquote>`);
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes("-")) {
      const head = splitRow(line);
      const aligns = splitRow(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : /^:-/.test(c) ? "left" : ""));
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) rows.push(splitRow(lines[i++]));
      const cell = (tag, text, idx) => {
        const a = aligns[idx];
        return `<${tag}${a ? ` style="text-align:${a}"` : ""}>${inline(text)}</${tag}>`;
      };
      html.push(`<table><thead><tr>${head.map((c, n) => cell("th", c, n)).join("")}</tr></thead><tbody>${rows.slice(0, 500).map((r) => `<tr>${head.map((_h, n) => cell("td", r[n] ?? "", n)).join("")}</tr>`).join("")}</tbody></table>`);
      continue;
    }

    const item = LIST_ITEM.exec(line);
    if (item && depth < MAX_DEPTH) {
      const ordered = /\d/.test(item[2][0]);
      const baseIndent = item[1].length;
      const items = [];
      while (i < lines.length) {
        const l = lines[i];
        const m = LIST_ITEM.exec(l);
        if (m && m[1].length <= baseIndent + 1) {
          if (/\d/.test(m[2][0]) !== ordered && m[1].length === baseIndent) break;
          items.push([m[3]]);
          i++;
        } else if (l.trim() !== "" && items.length > 0 && (m || /^ {2,}\S/.test(l))) {
          items[items.length - 1].push(l.replace(/^ {1,4}/, ""));
          i++;
        } else if (l.trim() === "" && items.length > 0 && i + 1 < lines.length && (/^ {2,}\S/.test(lines[i + 1]) || (LIST_ITEM.test(lines[i + 1]) && LIST_ITEM.exec(lines[i + 1])[1].length <= baseIndent + 1 && /\d/.test(LIST_ITEM.exec(lines[i + 1])[2][0]) === ordered))) {
          i++;
        } else break;
      }
      const li = items.map((parts) => {
        const first = parts[0];
        const rest = parts.slice(1);
        const nestedAt = rest.findIndex((r) => LIST_ITEM.test(r));
        const text = (nestedAt === -1 ? [first, ...rest] : [first, ...rest.slice(0, nestedAt)]).join("\n");
        const nested = nestedAt === -1 ? "" : blocks(rest.slice(nestedAt), base, depth + 1);
        return `<li>${inline(text)}${nested}</li>`;
      });
      html.push(`<${ordered ? "ol" : "ul"}>${li.join("")}</${ordered ? "ol" : "ul"}>`);
      continue;
    }

    const para = [line];
    i++;
    while (i < lines.length && lines[i].trim() !== "" && !isBlockStart(lines[i], lines[i + 1])) para.push(lines[i++]);
    html.push(`<p>${inline(para.join("\n"))}</p>`);
  }
  return html.join("\n");
}

/** Markdown source -> sanitised HTML fragment. Never throws. `baseHeading` is the level `#` becomes (default 2). */
export function renderMarkdown(md, options = {}) {
  const text = String(md ?? "").slice(0, MAX_INPUT).replace(/\r\n?/g, "\n").replace(/\t/g, "    ").replace(/\u0000/g, "");
  const base = Math.min(5, Math.max(1, Math.trunc(options.baseHeading ?? 2)));
  return blocks(text.split("\n"), base, 0);
}

/** Unconfirmed-claim placeholders (`[CONFIRM ...]`, `[TODO ...]`). Returns the matched snippets; empty when the text is clean. */
export function findPlaceholders(text) {
  const found = [];
  for (const m of String(text ?? "").matchAll(/\[(?:CONFIRM|TODO)[^\]\n]{0,80}\]?/gi)) found.push(m[0]);
  return found;
}
