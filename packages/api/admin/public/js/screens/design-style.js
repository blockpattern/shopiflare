// Design > Style: the colours and options of the theme in use. Choosing another theme is on the Themes page.
import { api } from "../lib/api.js";
import { clear, h } from "../lib/h.js";
import { isOwner } from "../lib/state.js";
import { button } from "../lib/ui.js";
import { notice, problemsBox, setProblems } from "./ops-kit.js";
import { clone } from "./ops-logic.js";
import { themeFormatProblems, themeValueProblems } from "./theme-logic.js";
import { themeFields } from "./theme-parts.js";

export async function mountStyle(host, env) {
  const all = await api.get("/api/admin/theme");
  if (!all.selectable) { host.append(notice("This store has a design of its own, written in code. ", "info", h("a", { href: "#/store/code" }, "How to change it"))); return; }
  const owner = isOwner();
  const key = `theme:${all.activeId}`;
  const { manifest, values } = await env.load(key);
  let saved = { ...values };
  let v = { ...values };
  let doc = { touch() {} };
  const problems = problemsBox([]);
  const panel = h("section", { class: "pn", "aria-labelledby": "th-h", dataset: { at: "customise" } });
  // The contrast warnings are beside the colours; the box repeats only what is not a colour pair.
  const touch = () => { setProblems(problems, themeFormatProblems(manifest, v)); if (!themeFormatProblems(manifest, v).length && env.setVars) env.setVars(manifest, v); doc.touch(); };
  const show = (next) => {
    v = { ...next };
    clear(panel).append(...[
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "th-h" }, `${manifest.name}: colours and options`), h("a", { href: "#/store/themes" }, "Choose another theme")),
      !owner && notice("Only the store owner can change this. You can see the current settings.", "info"),
      manifest.settings.length ? themeFields(manifest, v, { owner, onInput: touch }).el : h("p", { class: "mu" }, "This theme has no settings."),
      owner && manifest.settings.length > 0 && h("p", null, button("Reset to this theme's defaults", { onClick: () => show(Object.fromEntries(manifest.settings.map((d) => [d.key, d.default]))) })),
    ].filter(Boolean));
    touch();
  };
  host.append(problems, panel);
  show(v);
  if (!owner) return;
  doc = env.doc({
    key, label: `${manifest.name} style`, href: "#/store/design?page=style", norm: (x) => ({ ...saved, ...x }), get: () => clone(v), saved: () => clone(saved), set: show,
    problems: () => themeValueProblems(manifest, v), committed: (raw) => { saved = { ...raw.values }; show(saved); },
  });
}
