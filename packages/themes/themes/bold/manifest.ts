import type { ThemeManifest } from "@shopiflare/shared";

// Every colour pair the theme draws as text on a background is listed in `contrast`, so no customisation can make a page unreadable
// (the engine refuses to save a combination below 4.5:1). Defaults are checked by manifestProblems() in the conformance test.
//  - text on background / surface: body copy, headings, cards, form fields, the header, the sticker and panel faces
//  - muted on background / surface: secondary text (variant names, captions, small print). Never drawn on the accent or ink blocks.
//  - on-accent on accent: the top bar, the hero, accent bands, accent tiles and the primary button's label on ink bands
//  - background on text: every dark block ("ink"): the trust strip, the footer, steps, panel title bars, the selected option, the buttons on accent
//  - accent on text: accent drawn as text or numerals on the dark blocks (footer headings, step numbers)
// The accent itself is never text on the page background, because a punchy accent rarely has 4.5:1 against a light page.
export const manifest: ThemeManifest = {
  id: "bold",
  name: "Bold",
  description: "Loud and confident. Giant type, thick outlines, hard shadows and blocks of colour, with oversized pictures and prices. Fonts come from the visitor's own device.",
  bestFor: "Stores with energy: food, sport, toys, streetwear, anything that wants to be noticed",
  picture: { file: "hero.webp", alt: "A yellow lamp, a white vase and a red pitcher in a bright blue studio", width: 1920, height: 1080 },
  settings: [
    { key: "accent", label: "Accent colour", type: "color", default: "#ff6a1a", help: "The big blocks of colour: top bar, hero, buttons, price stickers." },
    { key: "onAccent", label: "Text on the accent colour", type: "color", default: "#0c1058", help: "Headlines and labels that sit on the accent." },
    { key: "text", label: "Text and outline colour", type: "color", default: "#0c1058", help: "Body text, outlines, shadows and the dark blocks." },
    { key: "muted", label: "Secondary text colour", type: "color", default: "#454b86", help: "Captions, variant names and small print." },
    { key: "background", label: "Page background", type: "color", default: "#f6f7ff" },
    { key: "surface", label: "Panel background", type: "color", default: "#dfe3ff", help: "Picture frames, form fields and the light colour blocks." },
    {
      key: "font", label: "Typeface", type: "choice", default: "system",
      options: [
        { value: "system", label: "Sans-serif (your device's interface font)", css: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif' },
        { value: "grotesque", label: "Grotesque sans-serif", css: '"Helvetica Neue", Helvetica, "Nimbus Sans", "Liberation Sans", Arial, sans-serif' },
        { value: "mono", label: "Monospace", css: 'ui-monospace, "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace' },
      ],
      help: "Fonts already on the visitor's device. Nothing is downloaded.",
    },
    {
      key: "headingCase", label: "Headings", type: "choice", default: "upper",
      options: [{ value: "upper", label: "ALL CAPS", css: "uppercase" }, { value: "normal", label: "Normal capitals", css: "none" }],
    },
    {
      key: "shadow", label: "Hard shadows", type: "choice", default: "hard",
      options: [{ value: "hard", label: "Offset shadows on buttons, cards and panels", css: "6px" }, { value: "none", label: "No shadows (outlines only)", css: "0px" }],
    },
    {
      key: "radius", label: "Corners", type: "choice", default: "soft",
      options: [{ value: "square", label: "Square", css: "0px" }, { value: "soft", label: "Soft", css: "8px" }, { value: "round", label: "Round", css: "20px" }],
    },
    {
      key: "imageFit", label: "Product photos", type: "choice", default: "fill",
      options: [{ value: "fill", label: "Fill the frame (edges may be cropped)", css: "cover" }, { value: "fit", label: "Show the whole photo", css: "contain" }],
      help: "Photos sit in frames of one shape so the page does not jump while they load.",
    },
  ],
  contrast: [
    { fg: "text", bg: "background" },
    { fg: "text", bg: "surface" },
    { fg: "muted", bg: "background" },
    { fg: "muted", bg: "surface" },
    { fg: "onAccent", bg: "accent" },
    { fg: "background", bg: "text" },
    { fg: "accent", bg: "text" },
  ],
};
