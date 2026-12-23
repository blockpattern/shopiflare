// Small rich-text editor (bold, italic, link, list) used for product descriptions, content entries and feature-block
// text. Output is passed through `sanitizeHtml` (an allow-list) before it is stored; the server sanitises again.
import { h } from "../lib/h.js";
import { button, modal } from "../lib/ui.js";

const ALLOWED = new Set(["P", "BR", "STRONG", "EM", "UL", "OL", "LI", "A", "H3"]);
const RENAME = { B: "STRONG", I: "EM", DIV: "P" };
const SAFE_HREF = /^(https?:\/\/|mailto:|\/(?!\/)|#)/i;

/** Allow-list sanitiser. Keeps p, br, strong, em, ul, ol, li, h3 and a[href]; everything else is unwrapped to its text. */
export function sanitizeHtml(html) {
  const doc = new DOMParser().parseFromString(`<body>${html || ""}</body>`, "text/html");
  const out = document.createElement("div");
  const walk = (src, dst) => {
    for (const node of [...src.childNodes]) {
      if (node.nodeType === 3) { dst.append(document.createTextNode(node.nodeValue)); continue; }
      if (node.nodeType !== 1) continue;
      let tag = node.tagName;
      if (["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "TEMPLATE"].includes(tag)) continue;
      tag = RENAME[tag] || tag;
      if (!ALLOWED.has(tag)) { walk(node, dst); continue; }
      const el = document.createElement(tag.toLowerCase());
      if (tag === "A") {
        const href = (node.getAttribute("href") || "").trim();
        if (!SAFE_HREF.test(href)) { walk(node, dst); continue; }
        el.setAttribute("href", href);
        if (/^https?:/i.test(href)) { el.setAttribute("rel", "noopener noreferrer"); }
      }
      if (tag !== "BR") walk(node, el);
      dst.append(el);
    }
  };
  walk(doc.body, out);
  // Bare text at the top level becomes a paragraph so the stored HTML is consistent.
  if (out.childNodes.length && [...out.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim())) {
    const p = document.createElement("p");
    while (out.firstChild && (out.firstChild.nodeType === 3 || ["STRONG", "EM", "A", "BR"].includes(out.firstChild.tagName))) p.append(out.firstChild);
    out.prepend(p);
  }
  return out.innerHTML.replace(/<p><\/p>/g, "").trim();
}
/** Plain text of an HTML string (for previews and "is it empty" checks). */
export function htmlToText(html) {
  const d = new DOMParser().parseFromString(`<body>${html || ""}</body>`, "text/html");
  return (d.body.textContent || "").replace(/\s+/g, " ").trim();
}

/**
 * richEditor({ value, label, id, onChange(html), rows, hint }) -> Node (a labelled field)
 * The editable area is a real textbox (contenteditable) with a toolbar of real buttons.
 */
export function richEditor(o) {
  const id = o.id || `rte${Math.random().toString(36).slice(2, 8)}`;
  const area = h("div", { class: "rte-area", id, contenteditable: "true", role: "textbox", "aria-multiline": "true", "aria-required": o.required ? "true" : undefined, "aria-labelledby": `${id}-l`, style: { minHeight: `${(o.rows || 3) * 22 + 20}px` } });
  area.innerHTML = sanitizeHtml(o.value || "");
  let saved = null;
  const emit = () => o.onChange && o.onChange(sanitizeHtml(area.innerHTML));
  area.addEventListener("input", emit);
  area.addEventListener("blur", () => { const s = sanitizeHtml(area.innerHTML); if (s !== area.innerHTML) area.innerHTML = s; });
  area.addEventListener("paste", (e) => { e.preventDefault(); const t = (e.clipboardData || window.clipboardData).getData("text/plain"); document.execCommand("insertText", false, t); });
  const keep = () => { const s = getSelection(); if (s && s.rangeCount && area.contains(s.anchorNode)) saved = s.getRangeAt(0).cloneRange(); };
  area.addEventListener("keyup", keep); area.addEventListener("mouseup", keep); area.addEventListener("focus", keep);
  const run = (cmd, arg) => { area.focus(); document.execCommand(cmd, false, arg); emit(); };
  const tool = (label, title, fn, content) => h("button", { type: "button", class: "rte-b", title, "aria-label": title, onmousedown: (e) => e.preventDefault(), onclick: fn }, content || label);
  const linkTool = tool("Link", "Add or edit a link", () => {
    keep();
    const url = h("input", { class: "in", type: "url", placeholder: "https://", "aria-label": "Link address" });
    const m = modal({ title: "Add link", body: h("div", { class: "fld" }, h("label", { class: "lb" }, "Address"), url, h("p", { class: "hint mu" }, "Use https://, mailto: or a path starting with /.")), actions: [
      button("Cancel", { onClick: () => m.close() }),
      button("Remove link", { onClick: () => { restore(); run("unlink"); m.close(); } }),
      button("Add link", { primary: true, onClick: () => { const v = url.value.trim(); if (!SAFE_HREF.test(v)) { url.setAttribute("aria-invalid", "true"); url.focus(); return; } restore(); run("createLink", v); m.close(); } }),
    ] });
    function restore() { area.focus(); if (saved) { const s = getSelection(); s.removeAllRanges(); s.addRange(saved); } }
  });
  const bar = h("div", { class: "rte-bar", role: "toolbar", "aria-label": `${o.label || "Text"} formatting` },
    tool("B", "Bold", () => run("bold"), h("b", null, "B")), tool("I", "Italic", () => run("italic"), h("i", null, "I")), linkTool, tool("List", "Bulleted list", () => run("insertUnorderedList")));
  const wrap = h("div", { class: "fld" },
    o.label && h("label", { class: "lb", id: `${id}-l`, onclick: () => area.focus() }, o.label, o.required && h("span", { class: "req", "aria-hidden": "true" }, " *"), o.optional && h("span", { class: "opt" }, " Optional")),
    !o.label && h("span", { id: `${id}-l`, class: "sr-only" }, "Text"),
    h("div", { class: "rte" }, bar, area),
    o.hint && h("p", { class: "hint mu" }, o.hint));
  wrap.rte = { area, set(html) { area.innerHTML = sanitizeHtml(html || ""); } };
  return wrap;
}
