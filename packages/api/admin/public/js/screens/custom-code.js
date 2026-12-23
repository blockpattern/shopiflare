// Online store > Custom code: tells an owner that the store's look can be coded from scratch, how that goes, and hands them the prompt for a coding
// assistant. The prompt is one file, guides/custom-code.md (tested in packages/api/test/custom-code-guide.test.ts); this page puts the owner's own
// words and which kind of store this is on top of it. It changes nothing in the store.
//   GET /api/admin/theme -> { selectable, activeId, themes[] }
import { api } from "../lib/api.js";
import { h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { state } from "../lib/state.js";
import { asyncClick, badge, button, textarea } from "../lib/ui.js";
import { copyText } from "./orders-ui.js";
import { downloadText, notice } from "./ops-kit.js";

const GUIDE = "/_admin/guides/custom-code.md";
const KEY = "shopiflare.customcode.v1"; // the description, kept in this browser only
const STEPS = [
  ["Say what you want", "Describe the look in your own words in the box on this page."],
  ["Give the prompt to a coding assistant", "Use one that can open your store's code folder and run commands, such as Claude Code, Codex or Cursor. Paste the prompt, or put the file in the folder and ask it to follow it."],
  ["Look at it on your computer", "It builds the design on a separate copy and shows you. Nothing on your live store changes yet. Ask for changes until you like it."],
  ["Put it live when you are ready", ""],
];

/** The guide with this store's facts and the owner's words on top. No keys, addresses or customer data go into it. */
export function customPrompt(guide, { name, selectable, themeId, wish }) {
  const facts = [
    `- Store name: ${name || "(not set)"}`,
    selectable ? `- This store offers ready-made themes; "${themeId}" is in use. Add the new design beside them.` : "- This store has one theme of its own, written in code. Change that theme.",
  ];
  return `# What I want\n\n${wish.trim() || "(I have not described the look yet. Ask me before you design anything.)"}\n\n${facts.join("\n")}\n\nFollow the guide below.\n\n---\n\n${guide}`;
}

export async function mountCustomCode(host, env) {
  env.setDirty(() => false);
  const theme = await api.get("/api/admin/theme");
  const now = (theme.themes.find((t) => t.active) || {}).manifest;
  let wish = "";
  try { wish = localStorage.getItem(KEY) || ""; } catch { /* private mode: it is not kept */ }
  // Fetched when the page opens: Safari only allows copying straight after a press, not after waiting for a download.
  const load = () => fetch(GUIDE).then((r) => { if (!r.ok) throw new Error("The guide could not be loaded. Try again."); return r.text(); });
  let guide = load().catch(() => null);
  const prompt = async () => {
    const text = (await guide) ?? (await (guide = load()));
    return customPrompt(text, { name: (state.store || {}).name, selectable: theme.selectable, themeId: theme.activeId, wish });
  };
  const box = textarea({ value: wish, rows: 5, maxlength: 4000, placeholder: "For example: a calm, dark shop for film cameras. Big photos, small type, one warm orange. It should feel like an old camera manual.", onInput: (e) => { wish = e.target.value; try { localStorage.setItem(KEY, wish); } catch { /* not kept */ } } });
  box.id = "cc-wish"; box.setAttribute("aria-describedby", "cc-wish-h");
  const live = theme.selectable
    ? "The new design appears under Online store, Themes. Preview it there, then press Use this theme. You can switch back the same way."
    : "This store's design is part of its code, so publishing the code changes the live store straight away. Do it at a quiet time, and keep the earlier version to go back to.";
  const say = h("p", { class: "mu", role: "status" });
  const panel = (id, title, ...body) => h("section", { class: "pn", "aria-labelledby": id }, h("div", { class: "pn-h" }, h("h2", { class: "ph2", id }, title)), ...body);

  host.append(h("div", { class: "c-narrow" },
    h("section", { class: "pn", "aria-labelledby": "cc-now" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "cc-now" }, "Your store can look like anything"), badge(theme.selectable ? "Ready-made theme" : "Custom coded", theme.selectable ? "" : "g")),
      h("p", null, theme.selectable
        ? `The theme in use is ${now ? now.name : theme.activeId}. If none of the themes fit, you can have your own coded, from the first line to the last, and switch to it when it is ready.`
        : "This store already runs on a design of its own, written in code. Use the prompt below to change it or to have a new one made."),
      h("p", { class: "mu" }, "You do not have to write the code yourself. A coding assistant can do it with the prompt on this page.")),
    panel("cc-make", "Get your prompt",
      h("div", { class: "fld" }, h("label", { class: "lb", for: "cc-wish" }, "What should it look like?"), box, h("p", { class: "hint mu", id: "cc-wish-h" }, "What you sell, the mood, colours, and sites you like. It is kept in this browser only.")),
      h("div", { class: "row" },
        button("Copy the prompt", { primary: true, icon: "copy", onClick: asyncClick(async () => { await copyText(await prompt()); say.textContent = "Copied. Paste it into your coding assistant, with your store's folder open."; }) }),
        button("Download as a file", { icon: "download", onClick: asyncClick(async () => { downloadText("custom-design.md", await prompt(), "text/markdown;charset=utf-8"); say.textContent = "Saved as custom-design.md. Put it in your store's folder and ask your coding assistant to follow it."; }) }),
        h("a", { class: "ext", href: GUIDE, target: "_blank", rel: "noopener" }, "Read the guide")), say),
    panel("cc-how", "How it works", h("ol", { class: "steps" }, STEPS.map(([t, d], i) => h("li", null, h("span", { class: "n", "aria-hidden": "true" }, String(i + 1)), h("div", null, h("b", null, t), h("small", null, d || live)))))),
    panel("cc-what", "What changes and what stays",
      h("ul", { class: "cl" },
        [["check", "Yours to design: every page visitors see, on every screen size."], ["check", "Stays as it is: products, prices, orders, checkout, emails and this admin."], ["check", "You can still edit home page sections, menus, pages and policies here afterwards."]].map(([i, t]) => h("li", null, h("span", { class: "ico" }, icon(i, 16)), h("div", { class: "grow" }, t))))),
    notice("Before it goes live, read every word on the new pages. Delivery, returns and warranty wording must come from Online store, Policies. Never give an assistant your Stripe keys or other secrets.", "info")));
}
