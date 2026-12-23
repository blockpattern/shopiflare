// Hero background editor: choose the built-in Arcade look or your own image, set a black overlay, switch the animated overlays
// on and off, and see the result in a live mini-preview that updates as you drag the slider (no save needed to see it).
// Field names follow HeroData in packages/api/src/content/schemas.ts: backgroundMode, backgroundImage, backgroundOverlay, effects.
import { clear, h } from "../lib/h.js";
import { field, select } from "../lib/ui.js";
import { mediaField, mediaSrc } from "./ops-kit.js";

/** Same ids and defaults as HERO_EFFECTS / DEFAULT_HERO_EFFECTS in schemas.ts. */
export const HERO_EFFECTS = [
  { id: "hud", label: "Score bar", desc: "1UP hearts and CREDIT 01 across the top." },
  { id: "coins", label: "Spinning coins", desc: "Coins floating and flipping." },
  { id: "sparkles", label: "Sparkles", desc: "Small stars drifting about." },
  { id: "popups", label: "Score pop-ups", desc: "+1UP and +100 floating up." },
  { id: "scanlines", label: "CRT scanlines", desc: "Screen lines with a slow glow sweep." },
  { id: "vignette", label: "Vignette", desc: "Darkens the corners to focus the middle." },
  { id: "dots", label: "Pixel dots", desc: "A fine retro dot grid." },
  { id: "gamify", label: "Gamified", desc: "Coins and stars float up from the bottom. Visitors click to pop them: coins +100, stars +75. Replaces spinning coins, sparkles and score pop-ups." },
];
/** Overlays the gamified mode replaces (they are ignored on the storefront while it is on). */
export const GAMIFY_REPLACES = ["coins", "sparkles", "popups"];
export const DEFAULT_EFFECTS = ["hud", "coins", "sparkles", "popups", "scanlines"];
export const DEFAULT_OVERLAY = 55;
const MODES = [{ id: "arcade", label: "Arcade (built in)" }, { id: "image", label: "Your own image" }];

export const heroMode = (d) => d.backgroundMode || (d.backgroundImage && (d.backgroundImage.r2Key || d.backgroundImage.externalUrl) ? "image" : "arcade");
export const heroOverlay = (d) => (Number.isInteger(d.backgroundOverlay) ? d.backgroundOverlay : DEFAULT_OVERLAY);
export const heroEffects = (d) => (Array.isArray(d.effects) ? d.effects : DEFAULT_EFFECTS);

/** The small preview: same layers as the storefront hero, scaled down, with sample text to judge legibility. */
function previewBox(d) {
  const mode = heroMode(d);
  const src = mode === "image" ? mediaSrc(d.backgroundImage) : "";
  const on = new Set(heroEffects(d));
  const box = h("div", { class: "hb-prev", role: "img", "aria-label": "Preview of the hero background" });
  if (src) box.append(h("div", { class: "hb-img", style: { backgroundImage: `url("${src.replace(/"/g, "%22")}")` } }));
  box.append(src ? h("div", { class: "hb-shade", style: { opacity: String(heroOverlay(d) / 100) } }) : h("div", { class: "hb-tint" }));
  if (on.has("dots")) box.append(h("div", { class: "hb-dots" }));
  if (on.has("vignette")) box.append(h("div", { class: "hb-vig" }));
  if (on.has("scanlines")) box.append(h("div", { class: "hb-scan" }));
  const game = on.has("gamify");
  if (game) {
    for (const [l, dur, dl, kind] of [[12, 5, 0, "c"], [38, 6, 2, "s"], [60, 5.5, 1, "c"], [84, 6.5, 3, "s"]]) {
      box.append(h("i", { class: `hb-rise ${kind === "c" ? "hb-coin" : "hb-spk"}`, style: { left: `${l}%`, animationDuration: `${dur}s`, animationDelay: `-${dl}s` } }, kind === "s" ? "✦" : ""));
    }
    box.append(h("i", { class: "hb-pop hb-pts", style: { left: "40%", top: "44%" } }, "+75"));
  }
  if (!game && on.has("coins")) for (const [l, t, dl] of [[44, 14, 0], [88, 60, 0.6], [58, 78, 1.1]]) box.append(h("i", { class: "hb-coin", style: { left: `${l}%`, top: `${t}%`, animationDelay: `${dl}s` } }));
  if (!game && on.has("sparkles")) for (const [l, t, dl] of [[30, 12, 0.3], [80, 18, 0.9], [8, 76, 1.4]]) box.append(h("i", { class: "hb-spk", style: { left: `${l}%`, top: `${t}%`, animationDelay: `${dl}s` } }, "✦"));
  if (!game && on.has("popups")) box.append(h("i", { class: "hb-pop", style: { left: "58%", top: "36%" } }, "+100"));
  if (on.has("hud")) box.append(h("div", { class: "hb-hud" }, h("span", null, "1UP ♥♥♥"), h("span", null, "CREDIT 01")));
  box.append(h("div", { class: "hb-copy" }, h("b", null, "SAMPLE HEADLINE"), h("span", null, "Your subhead sits here. Check it is easy to read.")));
  return box;
}

/**
 * Returns the editor nodes for a hero section. `d` is the section data (edited in place), `touch` marks the draft as changed.
 * The preview redraws on every change, including every step of the opacity slider.
 */
export function heroBackgroundFields(d, touch) {
  const host = h("div", { class: "hb" });
  const previewHost = h("div", { class: "hb-prev-host" });
  const hint = h("p", { class: "hint mu hb-hint", role: "status" });
  const drawPreview = () => {
    clear(previewHost).append(previewBox(d));
    const mode = heroMode(d);
    const hasImg = !!(d.backgroundImage && (d.backgroundImage.r2Key || d.backgroundImage.externalUrl));
    hint.textContent = mode === "image" && !hasImg
      ? "No image chosen yet, so the storefront shows the Arcade look until you add one."
      : mode === "image" && heroOverlay(d) < 30
        ? "Low overlay: the white headline can be hard to read on a bright image. Check the preview, and the live preview below after publishing."
        : "";
  };
  const change = () => { touch(); drawPreview(); };
  const setMode = (m) => { d.backgroundMode = m; change(); draw(); const sel = host.querySelector("#hb-mode"); sel && sel.focus(); };

  function draw() {
    clear(host);
    const mode = heroMode(d);
    host.append(field("Hero background", select(MODES.map((m) => ({ value: m.id, label: m.label })), mode, (e) => setMode(e.target.value)), { id: "hb-mode" }));
    if (mode === "image") {
      host.append(mediaField("Background image", d, "backgroundImage", change, { noAlt: true, hint: "Wide images work best (landscape, at least 1600 px). It is purely decorative, so no alt text is needed. Use only images you have the rights to." }));
      const val = h("output", { class: "hb-val" }, `${heroOverlay(d)}%`);
      const range = h("input", { type: "range", class: "hb-range", min: "0", max: "90", step: "5", value: String(heroOverlay(d)), "aria-label": "Black overlay opacity", oninput: (e) => { d.backgroundOverlay = Number(e.target.value); val.textContent = `${d.backgroundOverlay}%`; change(); } });
      host.append(field("Black overlay", h("div", { class: "hb-slider" }, range, val), { hint: "0% shows the image as it is, 90% is nearly black. Higher keeps the white headline readable." }));
    } else {
      host.append(h("p", { class: "hint mu" }, "The built-in dark arcade background: ink black with a red glow on the right."));
    }
    const fx = new Set(heroEffects(d));
    host.append(h("fieldset", { class: "hb-fx" }, h("legend", { class: "lb" }, "Animated overlays"),
      HERO_EFFECTS.map((e) => h("label", { class: "hb-fx-row" + (fx.has("gamify") && GAMIFY_REPLACES.includes(e.id) ? " hb-fx-off" : "") },
        h("input", { type: "checkbox", checked: fx.has(e.id), disabled: fx.has("gamify") && GAMIFY_REPLACES.includes(e.id), onchange: (ev) => {
          const cur = new Set(heroEffects(d));
          if (ev.target.checked) cur.add(e.id); else cur.delete(e.id);
          d.effects = HERO_EFFECTS.map((x) => x.id).filter((id) => cur.has(id));
          change();
          if (e.id === "gamify") draw();
        } }),
        h("span", null, h("b", null, e.label), " ", h("span", { class: "mu" }, fx.has("gamify") && GAMIFY_REPLACES.includes(e.id) ? "Off while Gamified is on." : e.desc))))));
    host.append(hint);
    drawPreview();
  }
  draw();
  return h("div", { class: "hb-wrap" }, previewHost, host);
}
