// Tiny DOM builder. h("div", { class: "pn", onclick: fn, style: { gap: "8px" }, dataset: { id: 1 } }, child, [children], "text")
// Strings are inserted as TEXT (never HTML), so user data cannot inject markup. Use `raw(htmlString)` only for trusted/sanitised HTML.
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (k === "dataset") Object.assign(el.dataset, v);
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === "value") el.value = v;
      else if (k === "checked" || k === "disabled" || k === "selected" || k === "hidden" || k === "required" || k === "readOnly") el[k] = !!v;
      else el.setAttribute(k, v === true ? "" : String(v));
    }
  }
  append(el, children);
  return el;
}
export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
/** Trusted HTML only (server-sanitised). */
export function raw(html) {
  const t = document.createElement("template");
  t.innerHTML = html;
  return t.content;
}
export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}
/** Inline SVG icon from the shared set in icons.js. */
export { icon } from "./icons.js";
