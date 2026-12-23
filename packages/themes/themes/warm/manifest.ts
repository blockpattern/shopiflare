import type { ThemeManifest } from "@shopiflare/shared";

// Every colour pair the theme draws as text on a background is listed in `contrast`, so no customisation can make a page unreadable
// (the engine refuses to save a combination below 4.5:1). Defaults are checked by manifestProblems() in the conformance test.
//  - text on background / surface / tint: body copy and headings on the page, on the oat panels and cards, and on the sage panels
//  - muted on background / surface / tint: secondary text (variant names, captions, counts). Muted text on a tinted ground is where warm
//    palettes usually fail, so all three are listed
//  - accent on background / surface / tint: links, the selected option and the focus ring, drawn as text or lines
//  - on-accent on accent: button labels, the clay announcement bar and the clay panel
//  - accent on on-accent: the inverted button inside a clay panel
//  - background on text: the cocoa footer and the cocoa panel, drawn in the page's own two colours the other way round
export const manifest: ThemeManifest = {
  id: "warm",
  name: "Warm",
  description: "Friendly and homely. An oat-coloured page, serif headings, soft rounded panels and arched photo frames, with clay and sage for colour.",
  bestFor: "Home, craft, food and lifestyle stores with a friendly voice",
  picture: { file: "hero.webp", alt: "A pink lamp, a vase and a pitcher in a dark red studio", width: 1920, height: 1080 },
  settings: [
    { key: "accent", label: "Accent colour", type: "color", default: "#9f4526", help: "Buttons, links, the announcement bar and the focus ring." },
    { key: "onAccent", label: "Text on the accent colour", type: "color", default: "#fffaf1", help: "The label on buttons." },
    { key: "text", label: "Text colour", type: "color", default: "#3a2a1f" },
    { key: "muted", label: "Secondary text colour", type: "color", default: "#6a5444", help: "Captions, variant names and small print." },
    { key: "background", label: "Page background", type: "color", default: "#f8f1e5" },
    { key: "surface", label: "Panel background", type: "color", default: "#f0e3cd", help: "Cards, form fields, the oat panels and image placeholders." },
    { key: "tint", label: "Second panel background", type: "color", default: "#dfe6d0", help: "The softer green-tinted panels (collections, sign-up)." },
    {
      key: "font", label: "Typeface", type: "choice", default: "serif",
      options: [
        { value: "serif", label: "Serif headings, soft sans-serif for the rest", css: '"Iowan Old Style", "Palatino Linotype", Palatino, Charter, Georgia, serif' },
        { value: "sans", label: "Soft sans-serif throughout", css: 'ui-rounded, "Avenir Next", Avenir, "Segoe UI", system-ui, sans-serif' },
      ],
      help: "Fonts already on the visitor's device. Nothing is downloaded.",
    },
    {
      key: "radius", label: "Corners", type: "choice", default: "soft",
      options: [{ value: "gentle", label: "Gentle", css: "12px" }, { value: "soft", label: "Soft", css: "20px" }, { value: "round", label: "Round", css: "30px" }],
    },
    {
      key: "imageFrame", label: "Photo frames", type: "choice", default: "soft",
      options: [
        { value: "soft", label: "Soft: arched on the home page, photos matted in cards", css: "1" },
        { value: "plain", label: "Plain: rounded photos, no mat", css: "0" },
      ],
    },
    {
      key: "sectionTint", label: "Coloured panels", type: "choice", default: "on",
      options: [{ value: "on", label: "On: oat and sage panels behind sections", css: "1" }, { value: "off", label: "Off: every section on the page background", css: "0" }],
    },
  ],
  contrast: [
    { fg: "text", bg: "background" },
    { fg: "text", bg: "surface" },
    { fg: "text", bg: "tint" },
    { fg: "muted", bg: "background" },
    { fg: "muted", bg: "surface" },
    { fg: "muted", bg: "tint" },
    { fg: "accent", bg: "background" },
    { fg: "accent", bg: "surface" },
    { fg: "accent", bg: "tint" },
    { fg: "onAccent", bg: "accent" },
    { fg: "accent", bg: "onAccent" },
    { fg: "background", bg: "text" },
  ],
};
