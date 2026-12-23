// The theme picker's cards and the colour and option fields, shared by Themes, the setup guide and the design editor.
import { h } from "../lib/h.js";
import { pageRequest, previewFrame } from "../lib/preview.js";
import { badge, button, field, input, select } from "../lib/ui.js";
import { HEX, contrastIssues } from "./theme-logic.js";

const swatches = (t) => h("div", { class: "th-sw", "aria-hidden": "true" }, t.manifest.settings.filter((s) => s.type === "color").slice(0, 5).map((s) => h("span", { class: "th-dot", style: { background: HEX.test(t.values[s.key]) ? t.values[s.key] : "transparent" }, title: s.label })));

/**
 * One card per theme with a real picture of this store in it (owner only: staff cannot preview the look).
 * themeCards({ themes, owner, view: { page, width }, onUse(theme), onPreview(theme)? }) -> { el, refresh() }
 */
export function themeCards({ themes, owner, view, onUse, onPreview, styleHref }) {
  const thumbs = [];
  const el = h("div", { class: `th-grid${owner ? " pic" : ""}` }, themes.map((t) => {
    const name = t.manifest.name;
    let pic = swatches(t);
    if (owner) {
      const f = previewFrame({ thumb: true, width: view.width, body: () => ({ themeId: t.manifest.id, settings: t.values, ...pageRequest(view.page) }) });
      thumbs.push(f);
      pic = f.el;
    }
    return h("article", { class: "pn th-card" + (t.active ? " on" : ""), "aria-label": name },
      pic,
      h("h3", { class: "ph2" }, name, " ", t.active && badge("In use", "g")),
      h("p", { class: "mu" }, t.manifest.description),
      t.manifest.bestFor && h("p", { class: "hint mu" }, "Suits: ", t.manifest.bestFor),
      owner && h("div", { class: "row th-act" },
        onPreview && button("Preview", { ariaLabel: `Preview ${name}`, onClick: () => onPreview(t) }),
        t.active && styleHref && h("a", { class: "b", href: styleHref }, "Colours and options"),
        !t.active && button("Use this theme", { ariaLabel: `Use this theme: ${name}`, onClick: () => onUse(t) })));
  }));
  return { el, refresh() { for (const f of thumbs) { f.setWidth(view.width); f.refresh(); } } };
}

/** The fields for one theme. Writes into `values`, calls onInput(), and warns next to a colour that is hard to read. -> { el, check() } */
export function themeFields(manifest, values, { owner, onInput }) {
  const warns = new Map();
  function check() {
    const issues = contrastIssues(manifest, values);
    for (const [key, w] of warns) { const mine = issues.filter((i) => i.keys[0] === key).map((i) => `${i.text}.`).join(" "); if (w.textContent !== mine) w.textContent = mine; }
  }
  const changed = () => { check(); onInput(); };
  const el = h("div", { class: "th-fields" }, manifest.settings.map((def) => {
    if (def.type !== "color") return field(def.label, select(def.options, values[def.key], (e) => { values[def.key] = e.target.value; changed(); }, { disabled: !owner }), { hint: def.help });
    const text = input({ value: values[def.key], maxlength: 7, ariaLabel: `${def.label} (hex)`, disabled: !owner, onInput: (e) => { values[def.key] = e.target.value.trim(); if (HEX.test(values[def.key])) picker.value = values[def.key]; changed(); } });
    const picker = h("input", { type: "color", class: "th-pick", value: HEX.test(values[def.key]) ? values[def.key] : "#000000", "aria-label": def.label, disabled: !owner, oninput: (e) => { values[def.key] = e.target.value; text.value = e.target.value; changed(); } });
    const warn = h("p", { class: "fld-warn", role: "status" });
    warns.set(def.key, warn);
    const f = field(def.label, h("div", { class: "th-colour" }, picker, text), { hint: def.help || `Default ${def.default}` });
    f.append(warn);
    return f;
  }));
  check();
  return { el, check };
}
