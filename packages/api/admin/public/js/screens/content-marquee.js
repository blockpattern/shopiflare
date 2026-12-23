// Design > On every page: the marquee and the announcement bar.
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { checkbox, field, input, toggle } from "../lib/ui.js";
import { notice, problemsBox, repeater, setProblems } from "./ops-kit.js";
import { hasOwnDesign, loadThemeSections } from "../lib/theme-sections.js";
import { MARQUEE_LIMITS, announcementProblems, claimsSale, clone, marqueeProblems, saleItems } from "./ops-logic.js";

/** Server value -> editor model (items become objects so rows can be reordered). */
const toModel = (m) => ({
  enabled: m.enabled !== false,
  items: (m.items || []).map((t) => ({ t })),
  speedSeconds: m.speedSeconds ?? 38,
  genuineSale: !!m.genuineSale,
});
const fromModel = (m) => ({
  enabled: m.enabled,
  items: m.items.map((i) => i.t.trim()).filter(Boolean),
  speedSeconds: Number(m.speedSeconds),
  genuineSale: !!m.genuineSale,
});
const annModel = (a) => ({ enabled: !!a.enabled, text: a.text || "", url: a.url || "" });
const annOut = (a) => ({ enabled: a.enabled, text: a.text.trim(), url: a.url.trim() === "" ? null : a.url.trim() });

export async function mountMarquee(host, env) {
  const [rawM, rawA] = await Promise.all([env.load("block:marquee"), env.load("block:announcement"), loadThemeSections()]);
  let savedM = toModel(rawM || {});
  let savedA = annModel(rawA || {});
  let m = clone(savedM);
  let a = clone(savedA);

  let docs = [];

  const problems = problemsBox([]);
  const saleHost = h("div");
  const mHost = h("section", { class: "pn", "aria-labelledby": "mq-h" });
  const aHost = h("section", { class: "pn", "aria-labelledby": "an-h" });

  function allProblems() {
    const out = [];
    const mm = fromModel(m);
    out.push(...marqueeProblems(mm, { genuineSale: m.genuineSale }), ...announcementProblems(annOut(a), { genuineSale: m.genuineSale }));
    return out;
  }
  function refresh() {
    drawSale();
    const p = allProblems();
    setProblems(problems, p);
    for (const d of docs) d.touch();
  }
  function drawSale() {
    const claims = saleItems(m.items.map((i) => i.t)).length > 0 || claimsSale(a.text);
    clear(saleHost);
    if (!claims && !m.genuineSale) return;
    saleHost.append(h("section", { class: "pn sale-box" }, h("div", { class: "row" }, checkbox(m.genuineSale, (v) => { m.genuineSale = v; refresh(); }, h("b", null, "A genuine sale is running")), claims ? h("span", { class: "bd y" }, "A message mentions a sale or discount") : h("span", { class: "bd" }, "No message mentions a sale")), h("p", { class: "mu hint" }, claims ? "Tick this only if a real, dated discount is running right now and your policies back it up. Untick it when the sale ends." : "Untick this when the sale ends so a later SALE message can't slip through without a check.")));
  }

  function drawMarquee() {
    const own = hasOwnDesign();
    clear(mHost);
    const en = toggle(m.enabled, (v) => { m.enabled = v; refresh(); }, own ? "Show the marquee" : "Show the line");
    mHost.append(
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "mq-h" }, own ? "Marquee strip" : "Top line"), en),
      h("div", { class: "fld" }, h("span", { class: "lb", id: "mq-items" }, "Messages"),
        repeater(m.items, { noun: "message", max: MARQUEE_LIMITS.maxItems, onChange: refresh, empty: "No messages yet.", make: () => ({ t: "" }),
          render: (it, i) => input({ value: it.t, maxlength: MARQUEE_LIMITS.maxLength, placeholder: "A short, true statement", "aria-label": `Message ${i + 1}`, onInput: (e) => { it.t = e.target.value; refresh(); } }) }),
        h("p", { class: "hint mu" }, "Short, true statements that your policies back up.")),
      own && field("Speed (seconds per loop)", input({ type: "number", value: m.speedSeconds, min: MARQUEE_LIMITS.minSpeed, max: MARQUEE_LIMITS.maxSpeed, inputmode: "numeric", onInput: (e) => { m.speedSeconds = e.target.value === "" ? "" : Number(e.target.value); refresh(); } }), { hint: "Lower is faster. 38 is the default. Visitors who prefer reduced motion see static text." }),
      h("p", { class: "hint mu" }, own ? "Shows on every page, in the theme's colour." : "A few short facts above the header on every page. The announcement bar takes its place while that is on."),
      notice([h("b", null, "Claims are checked before publishing. "), "A message like SALE or percent off needs a real, dated discount. Policies must back every claim."]),
    );
  }
  function drawAnnouncement() {
    clear(aHost);
    aHost.append(
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "an-h" }, "Announcement bar"), toggle(a.enabled, (v) => { a.enabled = v; refresh(); }, "Show the bar")),
      field("Text", input({ value: a.text, maxlength: 200, placeholder: "New lamps are in", onInput: (e) => { a.text = e.target.value; refresh(); } }), { hint: "One short line above the header. Keep it factual." }),
      field("Link (optional)", input({ value: a.url, maxlength: 500, placeholder: "/policies/shipping", onInput: (e) => { a.url = e.target.value; refresh(); } }), { hint: "A site path (/policies/shipping), an https:// URL or a mailto: link." }),
    );
  }

  host.append(problems, saleHost, mHost, aHost);
  drawMarquee(); drawAnnouncement(); refresh();

  const href = "#/store/design?page=everywhere";
  docs = [
    env.doc({ key: "block:marquee", label: hasOwnDesign() ? "Marquee strip" : "Top line", href, raw: () => clone(m), setRaw: (v) => { m = v; drawMarquee(); refresh(); }, norm: (v) => fromModel(toModel(v)), get: () => fromModel(m), saved: () => fromModel(savedM), problems: () => marqueeProblems(fromModel(m), { genuineSale: m.genuineSale }),
      set: (v) => { m = toModel(v); drawMarquee(); refresh(); }, committed: (v) => { savedM = toModel(v); m = clone(savedM); drawMarquee(); refresh(); } }),
    env.doc({ key: "block:announcement", label: "Announcement bar", href, raw: () => clone(a), setRaw: (v) => { a = v; drawAnnouncement(); refresh(); }, norm: (v) => annOut(annModel(v)), get: () => annOut(a), saved: () => annOut(savedA), problems: () => announcementProblems(annOut(a), { genuineSale: m.genuineSale }),
      set: (v) => { a = annModel(v); drawAnnouncement(); refresh(); }, committed: (v) => { savedA = annModel(v); a = clone(savedA); drawAnnouncement(); refresh(); } }),
  ];
}
