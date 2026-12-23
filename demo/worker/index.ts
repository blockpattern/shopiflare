// The demo's Worker: the engine plus the bundled themes (Clean, the default, Bold, Warm and Studio) and two plain reference themes, so Settings > Theme has
// something to pick and customise. A real store imports the bundled themes it wants, or its own (see docs/themes.md).
import { createWorker } from "@shopiflare/api";
import { referenceTheme } from "@shopiflare/shared";
import { bundledThemes } from "@shopiflare/themes";

export default createWorker({
  themes: [...bundledThemes, referenceTheme("reference", "Light"), referenceTheme("reference-dark", "Dark", true)],
  defaultThemeId: "clean",
});
