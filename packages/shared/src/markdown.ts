import { esc } from "./html.ts";

// A small, safe Markdown subset for policy pages, text pages and rich text fields written by staff.
//
// Safety model: every character of the input is HTML-escaped BEFORE any markup is recognised, so the only tags that can
// appear in the output are the ones this file emits. Links are the only attribute-bearing output; their URL must be
// `http:`, `https:`, `mailto:` or a site-relative path (`/policies/returns`), contain no whitespace or control characters,
// and never `javascript:`, `data:` or protocol-relative (`//host`) forms. Images and raw HTML are not supported (they are
// shown as plain text).
//
// Supported: headings (# .. ######), paragraphs, bold (** or __), italic (* or _), inline code, fenced code blocks, links,
// unordered and ordered lists (nested by indentation), blockquotes, horizontal rules, pipe tables, hard line breaks
// (two trailing spaces or a trailing backslash). A single newline inside a paragraph is a soft break (a space).

export interface MarkdownOptions {
  /** Heading level that `#` becomes. Default 2, because the page title is the `<h1>`. Clamped to 1..5. */
  baseHeading?: number;
}

const MAX_INPUT = 200_000;
const MAX_DEPTH = 4;

export function isSafeMarkdownUrl(raw: string): boolean {
  const url = raw.trim();
  if (url === "" || /[\u0000- \u007f-\u009f]/.test(url)) return false;
  if (url.startsWith("//") || url.includes("\\")) return false;
  if (url.startsWith("/") || url.startsWith("#")) return true;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url);
  if (!scheme) return false; // bare words and relative paths without a slash are not links
  const s = scheme[1]!.toLowerCase();
  return s === "http" || s === "https" || s === "mailto";
}

function inline(text: string): string {
  const codes: string[] = [];
  // 1. escape everything, 2. protect code spans from further formatting
  let out = esc(text.replace(/\u0000/g, ""));
  out = out.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_m, _t, body: string) => {
    codes.push(`<code>${body.trim()}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  // 3. links: [text](url) or [text](url "title"); not images (![alt](url) stays literal text)
  out = out.replace(/(?<!!)\[([^\]\n]{1,300})\]\(\s*([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?:\s+&quot;([^\n]*?)&quot;)?\s*\)/g, (m, label: string, url: string, title?: string) => {
    // The URL was escaped with the rest of the text; undo only `&amp;` for the safety test (it is a plain character here).
    const plain = url.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    if (!isSafeMarkdownUrl(plain)) return m;
    const external = /^https?:/i.test(plain);
    const attrs = `href="${url}"${title ? ` title="${title}"` : ""}${external ? ' rel="noopener noreferrer"' : ""}`;
    return `<a ${attrs}>${label}</a>`;
  });
  // 4. emphasis
  out = out.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(?<![A-Za-z0-9_])__(?=\S)([\s\S]*?\S)__(?![A-Za-z0-9_])/g, "<strong>$1</strong>");
  out = out.replace(/(?<!\*)\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/g, "<em>$1</em>");
  out = out.replace(/(?<![A-Za-z0-9_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![A-Za-z0-9_])/g, "<em>$1</em>");
  // 5. hard breaks, then soft breaks
  out = out.replace(/(?: {2,}|\\)\n/g, "<br>\n");
  // 6. restore code spans
  return out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => codes[Number(i)] ?? "");
}

const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const FENCE = /^ {0,3}(```+|~~~+)\s*([A-Za-z0-9_-]*)\s*$/;
const LIST_ITEM = /^( *)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/;

function splitRow(line: string): string[] {
  let l = line.trim();
  if (l.startsWith("|")) l = l.slice(1);
  if (l.endsWith("|") && !l.endsWith("\\|")) l = l.slice(0, -1);
  return l.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, "|").trim());
}

function isBlockStart(line: string, next: string | undefined): boolean {
  return HEADING.test(line) || HR.test(line) || FENCE.test(line) || QUOTE.test(line) || LIST_ITEM.test(line) || (line.includes("|") && next !== undefined && TABLE_SEP.test(next) && next.includes("-"));
}

function blocks(lines: string[], base: number, depth: number): string {
  const html: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1]!;
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(marker[0]!.repeat(marker.length))) body.push(lines[i++]!);
      i++; // closing fence (or end of input)
      html.push(`<pre><code>${esc(body.join("\n"))}</code></pre>`);
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min(6, heading[1]!.length + base - 1);
      html.push(`<h${level}>${inline(heading[2]!)}</h${level}>`);
      i++;
      continue;
    }

    if (HR.test(line)) {
      html.push("<hr>");
      i++;
      continue;
    }

    if (QUOTE.test(line) && depth < MAX_DEPTH) {
      const inner: string[] = [];
      while (i < lines.length && lines[i]!.trim() !== "" && QUOTE.test(lines[i]!)) inner.push(QUOTE.exec(lines[i]!)![1]!), i++;
      html.push(`<blockquote>${blocks(inner, base, depth + 1)}</blockquote>`);
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]!) && lines[i + 1]!.includes("-")) {
      const head = splitRow(line);
      const aligns = splitRow(lines[i + 1]!).map((c) => (/^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : /^:-/.test(c) ? "left" : ""));
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim() !== "" && lines[i]!.includes("|")) rows.push(splitRow(lines[i++]!));
      const cell = (tag: string, text: string, idx: number): string => {
        const a = aligns[idx];
        return `<${tag}${a ? ` style="text-align:${a}"` : ""}>${inline(text)}</${tag}>`;
      };
      html.push(
        `<table><thead><tr>${head.map((c, n) => cell("th", c, n)).join("")}</tr></thead><tbody>${rows
          .slice(0, 500)
          .map((r) => `<tr>${head.map((_h, n) => cell("td", r[n] ?? "", n)).join("")}</tr>`)
          .join("")}</tbody></table>`,
      );
      continue;
    }

    const item = LIST_ITEM.exec(line);
    if (item && depth < MAX_DEPTH) {
      const ordered = /\d/.test(item[2]![0]!);
      const baseIndent = item[1]!.length;
      const items: string[][] = [];
      while (i < lines.length) {
        const l = lines[i]!;
        const m = LIST_ITEM.exec(l);
        if (m && m[1]!.length <= baseIndent + 1) {
          if ((/\d/.test(m[2]![0]!)) !== ordered && m[1]!.length === baseIndent) break; // a different list type starts a new list
          items.push([m[3]!]);
          i++;
        } else if (l.trim() !== "" && items.length > 0 && (m || /^ {2,}\S/.test(l))) {
          items[items.length - 1]!.push(l.replace(/^ {1,4}/, ""));
          i++;
        } else if (l.trim() === "" && items.length > 0 && i + 1 < lines.length && (/^ {2,}\S/.test(lines[i + 1]!) || (LIST_ITEM.test(lines[i + 1]!) && LIST_ITEM.exec(lines[i + 1]!)![1]!.length <= baseIndent + 1 && /\d/.test(LIST_ITEM.exec(lines[i + 1]!)![2]![0]!) === ordered))) {
          i++; // blank line inside the list
        } else break;
      }
      const li = items.map((parts) => {
        const first = parts[0]!;
        const rest = parts.slice(1);
        const nestedAt = rest.findIndex((r) => LIST_ITEM.test(r));
        const text = (nestedAt === -1 ? [first, ...rest] : [first, ...rest.slice(0, nestedAt)]).join("\n");
        const nested = nestedAt === -1 ? "" : blocks(rest.slice(nestedAt), base, depth + 1);
        return `<li>${inline(text)}${nested}</li>`;
      });
      html.push(`<${ordered ? "ol" : "ul"}>${li.join("")}</${ordered ? "ol" : "ul"}>`);
      continue;
    }

    // paragraph
    const para: string[] = [line];
    i++;
    while (i < lines.length && lines[i]!.trim() !== "" && !isBlockStart(lines[i]!, lines[i + 1])) para.push(lines[i++]!);
    html.push(`<p>${inline(para.join("\n"))}</p>`);
  }
  return html.join("\n");
}

/** Renders the Markdown subset described above to a safe HTML fragment. Never throws. */
export function renderMarkdown(md: string, options: MarkdownOptions = {}): string {
  const text = String(md ?? "")
    .slice(0, MAX_INPUT)
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "    ")
    .replace(/\u0000/g, "");
  const base = Math.min(5, Math.max(1, Math.trunc(options.baseHeading ?? 2)));
  return blocks(text.split("\n"), base, 0);
}
