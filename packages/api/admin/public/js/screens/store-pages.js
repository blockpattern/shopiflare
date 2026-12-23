// Online store pages: Design, Themes, Pages, Menus and footer, Policies. What can be published from an editor with a preview runs in the design
// workspace (workspace.js); Themes and Pages have their own page hosts.
import { hostPage } from "../lib/page.js";
import { route } from "../lib/router.js";
import { mountFooter, mountPolicy, mountTrust } from "./content-footer.js";
import { mountCategoryPages, mountProductPages } from "./content-layouts.js";
import { mountMarquee } from "./content-marquee.js";
import { mountNavigation } from "./content-nav.js";
import { mountPages } from "./content-pages.js";
import { mountHomepage } from "./content.js";
import { mountCustomCode } from "./custom-code.js";
import { mountStyle } from "./design-style.js";
import { mountTheme } from "./settings-theme.js";
import { workspace } from "./workspace.js";

route("/store/design", (ctx) => workspace(ctx, { param: "page", label: "What to design", parts: [
  { id: "home", label: "Home page", mount: mountHomepage },
  { id: "product", label: "Product pages", mount: mountProductPages },
  { id: "category", label: "Category pages", mount: mountCategoryPages },
  { id: "everywhere", label: "On every page", choose: true, mount: async (host, env) => { await mountMarquee(host, env); await mountTrust(host, env); } },
  { id: "style", label: "Style", choose: true, mount: mountStyle },
] }));
route("/store/themes", (ctx) => hostPage(ctx, { parts: [{ id: "themes", mount: mountTheme }] }));
route("/store/code", (ctx) => hostPage(ctx, { sub: "Have your store's design made in code, just for you.", parts: [{ id: "code", mount: mountCustomCode }] }));
route("/store/pages", (ctx) => hostPage(ctx, { sub: "About, help and policy pages.", parts: [{ id: "pages", mount: mountPages }] }));
route("/store/menus", (ctx) => workspace(ctx, { sub: "The links at the top and bottom of every page.", label: "Menus and footer", parts: [
  { id: "menus", label: "Menus", choose: true, mount: mountNavigation },
  { id: "footer", label: "Footer", choose: true, mount: mountFooter },
] }));
route("/store/policies", (ctx) => workspace(ctx, { sub: "The delivery, returns and warranty wording customers see.", parts: [{ id: "policies", choose: true, start: "product", mount: mountPolicy }] }));
