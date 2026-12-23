import type { Theme } from "@shopiflare/shared";
import bold from "../themes/bold/index.ts";
import clean from "../themes/clean/index.ts";
import studio from "../themes/studio/index.ts";
import warm from "../themes/warm/index.ts";

// The themes that ship with Shopiflare. Each theme is a folder in `packages/themes/themes/<id>/` with an `index.ts` (the Theme) and a
// `public/` folder (its stylesheet, images). To add a theme: add the folder, add one import and one line below. To remove one: delete the
// line (and the folder when no install needs it). Nothing else changes: stores that had picked a removed theme fall back to the default.
//
// An install does not have to use this list. It can import single themes (`@shopiflare/themes/<id>`) so only those are bundled
// into its Worker, and add its own beside them.

export const bundledThemes: readonly Theme[] = [clean, bold, warm, studio];

/** The theme ids shipped here, for tools and docs. */
export const bundledThemeIds: readonly string[] = bundledThemes.map((t) => t.id);
