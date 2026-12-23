// Pure logic for themes (no DOM), so it can be unit tested. The contrast check is the server's (packages/shared/src/contrast.ts and
// theme-settings.ts), copied so the owner is told while choosing a colour; theme-logic.test.ts fails if the two ever disagree.
export const HEX = /^#[0-9a-fA-F]{6}$/;

/** Values the server would refuse as malformed (string[]). */
export function themeFormatProblems(manifest, values) {
  const out = [];
  for (const def of manifest.settings) {
    const v = values[def.key];
    if (def.type === "color" && !HEX.test(String(v ?? ""))) out.push(`${def.label}: use a colour like #1a2b3c`);
    if (def.type === "choice" && !def.options.some((o) => o.value === v)) out.push(`${def.label}: pick one of the options`);
  }
  return out;
}

const channel = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const luminance = (hex) => { const n = Number.parseInt(hex.slice(1), 16); return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255); };
export function contrastRatio(a, b) { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); }

/** Colour pairs too close to read: [{ keys: [fg, bg], text }]. */
export function contrastIssues(manifest, values) {
  const label = (k) => (manifest.settings.find((s) => s.key === k) || {}).label || k;
  return (manifest.contrast || []).flatMap((c) => {
    const [fg, bg, min] = [values[c.fg], values[c.bg], c.min ?? 4.5];
    if (!HEX.test(fg || "") || !HEX.test(bg || "")) return [];
    const ratio = contrastRatio(fg, bg);
    return ratio < min ? [{ keys: [c.fg, c.bg], text: `${label(c.fg)} on ${label(c.bg)} is hard to read (contrast ${ratio.toFixed(1)}:1, needs at least ${min}:1)` }] : [];
  });
}

/** Everything that stops a save (string[]). */
export const themeValueProblems = (manifest, values) => { const f = themeFormatProblems(manifest, values); return f.length ? f : contrastIssues(manifest, values).map((c) => c.text); };
