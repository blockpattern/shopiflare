// The footer (Menus and footer), the trust strip (Design, On every page) and the policy copy (Policies). Each is one document of the workspace.
import { api } from "../lib/api.js";
import { clear, h } from "../lib/h.js";
import { input, select } from "../lib/ui.js";
import { hasOwnDesign } from "../lib/theme-sections.js";
import { notice, problemsBox, repeater, setProblems, textField } from "./ops-kit.js";
import { LIMITS, POLICY_FIELDS, TRUST_ICONS, clone, footerProblems, policyProblems, trustProblems } from "./ops-logic.js";

// ======================================================================================= Footer and trust strip
const footerOut = (f) => ({ tagline: f.tagline.trim(), disclaimer: f.disclaimer.trim(), columns: f.columns.filter((c) => c.title.trim() || c.links.length).map((c) => ({ title: c.title.trim(), links: c.links.filter((l) => l.label.trim() || l.url.trim()).map((l) => ({ label: l.label.trim(), url: l.url.trim() })) })) });
const trustOut = (t) => ({ title: t.title.trim(), items: t.items.filter((i) => i.label.trim()).map((i) => ({ icon: i.icon, label: i.label.trim() })) });
const footerModel = (f) => ({ tagline: f.tagline || "", disclaimer: f.disclaimer || "", columns: (f.columns || []).map((c) => ({ title: c.title || "", links: (c.links || []).map((l) => ({ label: l.label || "", url: l.url || "" })) })) });
const trustModel = (t) => ({ title: t.title || "", items: (t.items || []).map((i) => ({ icon: i.icon || "star", label: i.label || "" })) });

function drawFooter(fHost, f, touch) {
  clear(fHost).append(
    h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "ft-h" }, "Footer")),
    textField("Tagline", f, "tagline", touch, { max: 300, multiline: true, rows: 2, hint: "The short line under the logo. Optional." }),
    h("div", { class: "fld" }, h("span", { class: "lb" }, "Link columns"),
      repeater(f.columns, { noun: "column", max: LIMITS.footerColumns, onChange: touch, empty: "No columns set: the storefront builds Shop, Support and Legal columns for you.", make: () => ({ title: "", links: [] }),
        render: (c) => h("div", { class: "rp-fields" },
          textField("Column title", c, "title", touch, { max: 40, required: true }),
          repeater(c.links, { noun: "link", max: LIMITS.footerLinks, onChange: touch, addLabel: "Add link", make: () => ({ label: "", url: "" }),
            render: (l) => h("div", { class: "cta-row" }, input({ value: l.label, maxlength: 60, placeholder: "Label", "aria-label": "Link label", onInput: (e) => { l.label = e.target.value; touch(); } }), input({ value: l.url, maxlength: 500, placeholder: "/policies/shipping", "aria-label": "Link address", onInput: (e) => { l.url = e.target.value; touch(); } })) })) }),
      h("p", { class: "hint mu" }, "Up to 4 columns of up to 12 links. A link is a site path (/policies/returns), an https:// URL or a mailto: link.")),
    textField("Disclaimer", f, "disclaimer", touch, { max: 1500, multiline: true, rows: 5, required: true, hint: "Shown on every page. Use {storeName} for the store name. Keep it true: delivery estimates, what is not included, and that product names belong to their owners." }),
  );
}
function drawTrust(tHost, t, touch) {
  clear(tHost).append(
    h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "ts-h" }, "Trust strip")),
    textField("Title", t, "title", touch, { max: 60, hint: hasOwnDesign() ? "Heading above the badges." : "Read out by screen readers. Not shown." }),
    h("div", { class: "fld" }, h("span", { class: "lb" }, "Badges"),
      repeater(t.items, { noun: "badge", max: LIMITS.trustItems, onChange: touch, empty: "No badges.", make: () => ({ icon: "star", label: "" }),
        render: (it) => h("div", { class: hasOwnDesign() ? "cta-row icon-row" : "rp-fields" }, hasOwnDesign() && select(TRUST_ICONS, it.icon, (e) => { it.icon = e.target.value; touch(); }, {}), input({ value: it.label, maxlength: 60, placeholder: "A short, true statement", "aria-label": "Badge text", onInput: (e) => { it.label = e.target.value; touch(); } })) })),
    notice([h("b", null, "Only state what is true. "), "These badges appear on the homepage and product pages. Wording about shipping, warranty and returns must match your policy copy."]),
  );
  tHost.querySelectorAll(".icon-row select").forEach((s) => s.setAttribute("aria-label", "Badge icon"));
}

/** One panel around a content block: its problems, its fields, and its place in the design workspace. */
function panelDoc(host, env, { id, key, label, href, raw, model, out, check, draw }) {
  let saved = model(raw || {});
  let v = clone(saved);
  let doc = { touch() {} };
  const problems = problemsBox([]);
  const panel = h("section", { class: "pn", "aria-labelledby": id });
  const touch = () => { setProblems(problems, check(out(v))); doc.touch(); };
  const show = (next) => { v = next; draw(panel, v, touch); touch(); };
  host.append(problems, panel);
  show(v);
  doc = env.doc({ key, label, href, raw: () => clone(v), setRaw: show, norm: (x) => out(model(x)), get: () => out(v), saved: () => out(saved), set: (x) => show(model(x)), problems: () => check(out(v)), committed: (x) => { saved = model(x); show(clone(saved)); } });
}

export async function mountFooter(host, env) {
  panelDoc(host, env, { id: "ft-h", key: "block:footer", label: "Footer", href: "#/store/menus?part=footer", raw: await env.load("block:footer"), model: footerModel, out: footerOut, check: footerProblems, draw: drawFooter });
}
export async function mountTrust(host, env) {
  panelDoc(host, env, { id: "ts-h", key: "block:trust_strip", label: "Trust strip", href: "#/store/design?page=everywhere&at=trust-strip", raw: await env.load("block:trust_strip"), model: trustModel, out: trustOut, check: trustProblems, draw: drawTrust });
}

// ======================================================================================= Policy copy
const policyModel = (v) => Object.fromEntries(POLICY_FIELDS.map((p) => [p.key, v[p.key] || ""]));
const policyOut = (v) => Object.fromEntries(POLICY_FIELDS.map((p) => [p.key, String(v[p.key]).trim()]));
function drawPolicy(form, d, touch) {
  clear(form).append(
    h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "pc-h" }, "Policy copy")),
    notice([h("b", null, "These are legal claims. "), "This wording is shown on product pages, the cart, checkout, the home page and the footer. Changing it changes every page at once, so keep it identical to your published policy pages and true for every order."]),
    ...POLICY_FIELDS.map((p) => textField(p.label, d, p.key, touch, { max: p.max, multiline: true, rows: p.rows, required: !p.optional, hint: p.hint })),
  );
}
export async function mountPolicy(host, env) {
  panelDoc(host, env, { id: "pc-h", key: "block:policy_copy", label: "Policy copy", href: "#/store/policies", raw: await env.load("block:policy_copy"), model: policyModel, out: policyOut, check: policyProblems, draw: drawPolicy });
  await policyPages(host);
}
/** The full policy pages, next to the short lines that must agree with them. They are written under Pages. */
async function policyPages(host) {
  const box = h("section", { class: "pn", "aria-labelledby": "pp-h" }, h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "pp-h" }, "Policy pages"), h("a", { class: "b s", href: "#/store/pages" }, "All pages")));
  host.append(box);
  const r = await api.get("/api/admin/pages").catch(() => null);
  if (!r) { box.append(h("p", { class: "mu" }, "The list of pages could not be loaded. Open Pages to see them.")); return; }
  const list = (r.pages || r.items || []).filter((p) => p.kind === "policy");
  box.append(h("p", { class: "mu" }, list.length ? "The full text behind the lines above. Keep the two in agreement." : "No policy pages yet. Shoppers and Google Shopping look for shipping, returns, privacy and terms pages: write them under Pages."),
    list.length ? h("ul", { class: "cl" }, list.map((p) => h("li", null, h("div", { class: "grow" }, h("a", { href: `#/store/pages?page=${encodeURIComponent(p.id)}` }, p.title), h("small", null, `/policies/${p.slug}${p.published === true || p.published === 1 ? "" : " · not published"}`))))) : "");
}
