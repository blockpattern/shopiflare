import type { ThemeManifest } from "@shopiflare/shared";

// Colour pairs the theme draws, so no saved combination can make a page unreadable:
//  - text on background needs 7:1, not 4.5:1. Words on photographs sit on a veil of the page colour at 88%. At 7:1 the words still reach
//    4.5:1 when the photograph under that veil is pure white or pure black. The same pair turned round is the light "sheet" (forms,
//    receipts, cart), whose quieter text is 82% text colour and stays above 4.5:1 for the same reason.
//  - accent on background / surface is drawn only as focus rings, dots and very large numerals, so 3:1 is enough (WCAG 1.4.3 and 1.4.11).
//  - the photo panel colour never has text on it, so it is in no pair.
export const manifest: ThemeManifest = {
  id: "studio",
  name: "Studio",
  description: "Photographs from edge to edge with very large words on them. A deep green page, cream text, an orange accent, and price tags pinned to the pictures.",
  bestFor: "Shops that sell on looks: homeware, fashion, art and design",
  picture: { file: "hero.webp", alt: "An orange lamp, a white vase and a pitcher in a dark green studio", width: 1920, height: 1080 },
  settings: [
    { key: "background", label: "Page background", type: "color", default: "#0b3a2c", help: "Also the colour behind words on photographs." },
    { key: "text", label: "Text colour", type: "color", default: "#f7efe2", help: "Also the background of forms, receipts and the cart." },
    { key: "muted", label: "Secondary text colour", type: "color", default: "#c2d0c2", help: "Captions and small print." },
    { key: "surface", label: "Panel background", type: "color", default: "#12493a", help: "Quiet bands and empty picture frames." },
    { key: "accent", label: "Accent colour", type: "color", default: "#ff7a45", help: "Add to cart, tags and the focus ring." },
    { key: "onAccent", label: "Text on the accent colour", type: "color", default: "#0b3a2c" },
    { key: "paper", label: "Behind product photos", type: "color", default: "#f6efe4" },
    {
      key: "font", label: "Headline typeface", type: "choice", default: "funnel",
      options: [
        { value: "funnel", label: "Funnel Display", css: '"Funnel Display", "Funnel Fallback", system-ui, sans-serif' },
        { value: "sans", label: "Sans-serif from the visitor's device", css: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif' },
        { value: "serif", label: "Serif from the visitor's device", css: '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif' },
      ],
      help: "Funnel Display is an 18 KB file served by your store. The other two download nothing.",
    },
    {
      key: "weight", label: "Headline weight", type: "choice", default: "medium",
      options: [{ value: "light", label: "Light", css: "400" }, { value: "medium", label: "Medium", css: "500" }, { value: "bold", label: "Bold", css: "700" }],
    },
    {
      key: "corners", label: "Buttons and fields", type: "choice", default: "round",
      options: [{ value: "round", label: "Round", css: "2rem" }, { value: "soft", label: "Soft", css: ".5rem" }, { value: "square", label: "Square", css: "0" }],
      help: "Photographs always keep square corners.",
    },
    {
      key: "shade", label: "Shade on pictures with words", type: "choice", default: "none",
      options: [{ value: "none", label: "None", css: "0%" }, { value: "some", label: "Some", css: "22%" }, { value: "more", label: "More", css: "45%" }],
      help: "Lays the page colour over the whole picture. Words always have a darker patch behind them, whatever you pick.",
    },
    {
      key: "focus", label: "Main subject of the first picture", type: "choice", default: "leftish",
      options: [
        { value: "left", label: "Left", css: "20%" }, { value: "leftish", label: "Left of centre", css: "35%" }, { value: "centre", label: "Centre", css: "50%" },
        { value: "rightish", label: "Right of centre", css: "65%" }, { value: "right", label: "Right", css: "80%" },
      ],
      help: "Phones show a slice of a wide picture. This part stays in view, and the price tag points at it.",
    },
    {
      key: "tagHeight", label: "Height of the price tag", type: "choice", default: "upper",
      options: [{ value: "upper", label: "Upper", css: "36%" }, { value: "middle", label: "Middle", css: "54%" }, { value: "lower", label: "Lower", css: "72%" }],
      help: "Shown on the first picture when a featured product is set there.",
    },
    {
      key: "photoTone", label: "Product photo background", type: "choice", default: "blend",
      options: [{ value: "blend", label: "Blend white into the photo colour", css: "multiply" }, { value: "natural", label: "Leave photos as they are", css: "normal" }],
      help: "Blending gives photos on white one shared background. It warms their colours slightly.",
    },
    {
      key: "imageFit", label: "Product photos", type: "choice", default: "fill",
      options: [{ value: "fill", label: "Fill the frame (edges may be cropped)", css: "cover" }, { value: "fit", label: "Show the whole photo", css: "contain" }],
    },
  ],
  contrast: [
    { fg: "text", bg: "background", min: 7 },
    { fg: "text", bg: "surface" },
    { fg: "muted", bg: "background" },
    { fg: "muted", bg: "surface" },
    { fg: "onAccent", bg: "accent" },
    { fg: "accent", bg: "background", min: 3 },
    { fg: "accent", bg: "surface", min: 3 },
  ],
};
