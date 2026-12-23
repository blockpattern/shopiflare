import type { ThemeManifest } from "@shopiflare/shared";

// Every colour pair the theme draws as text on a background is listed in `contrast`, so no customisation can make a page unreadable
// (the engine refuses to save a combination below 4.5:1). Defaults are checked by manifestProblems() in the conformance test.
//  - text on background / surface: body copy, headings, cards, the form fields
//  - muted on background / surface: secondary text (variant names, captions, footer text)
//  - accent on background / surface: links, prices of the selected option and the focus ring, drawn as text or lines
//  - on-accent on accent: button labels and the accent band
//  - background on text: the dark band ("ink" tone), drawn in the page's own two colours the other way round
export const manifest: ThemeManifest = {
  id: "clean",
  name: "Clean",
  description: "Quiet and spacious. A white page, plain type and one accent colour, with large product photography and facts set out in ruled lists.",
  bestFor: "Design-led stores with a small, considered catalogue",
  picture: { file: "hero.webp", alt: "A red lamp, a white vase and a black pitcher in a white studio", width: 1920, height: 1080 },
  settings: [
    { key: "accent", label: "Accent colour", type: "color", default: "#1b5e48", help: "Buttons, links and the focus ring." },
    { key: "onAccent", label: "Text on the accent colour", type: "color", default: "#ffffff", help: "The label on buttons." },
    { key: "text", label: "Text colour", type: "color", default: "#14171a" },
    { key: "muted", label: "Secondary text colour", type: "color", default: "#565e5a", help: "Captions, variant names and small print." },
    { key: "background", label: "Page background", type: "color", default: "#ffffff" },
    { key: "surface", label: "Panel background", type: "color", default: "#f1f4f2", help: "Image placeholders, form fields and quiet bands." },
    {
      key: "font", label: "Typeface", type: "choice", default: "sans",
      options: [
        { value: "sans", label: "Sans-serif (your device's interface font)", css: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif' },
        { value: "humanist", label: "Humanist sans-serif", css: 'Seravek, "Gill Sans Nova", Ubuntu, Calibri, "DejaVu Sans", sans-serif' },
        { value: "serif", label: "Serif", css: '"Iowan Old Style", "Palatino Linotype", Palatino, Charter, Georgia, serif' },
      ],
      help: "Fonts already on the visitor's device. Nothing is downloaded.",
    },
    {
      key: "radius", label: "Corners", type: "choice", default: "soft",
      options: [{ value: "square", label: "Square", css: "0" }, { value: "soft", label: "Soft", css: "6px" }, { value: "round", label: "Round", css: "14px" }],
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
    { fg: "accent", bg: "background" },
    { fg: "accent", bg: "surface" },
    { fg: "onAccent", bg: "accent" },
    { fg: "background", bg: "text" },
  ],
};
