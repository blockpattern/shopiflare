// Page hosts: they mount an editor body (mountX(host, env)) as a page, guard unsaved edits and wire the header buttons.
// env = { ctx, state, setActions, setDirty, goToTab, isCurrent }. A body can be mounted by any page, so a screen can move without changing.
import { clear, h } from "./h.js";
import { navigate, setQuery } from "./router.js";
import { state } from "./state.js";
import { spinner, tabs } from "./ui.js";
import { confirmLeave, loadErrorBox, setDirtyCheck } from "../screens/ops-kit.js";

/**
 * hostPage(ctx, { sub, parts, param }) -> Node
 * parts: [{ id, label, mount }]. One part: a plain page. Several: a tab bar kept in ?<param>=, asking before unsaved edits are dropped.
 */
export function hostPage(ctx, { sub, parts, param = "part", label }) {
  let part = parts.find((p) => p.id === ctx.query.get(param)) || parts[0];
  let dirty = () => false;
  let seq = 0;
  const tabBar = h("div");
  const body = h("div", { class: "c-body" });
  const drawTabs = () => parts.length > 1 && clear(tabBar).append(tabs(parts.map((p) => ({ id: p.id, label: p.label })), part.id, (id) => go(parts.find((p) => p.id === id)), { label }));
  async function go(next, first = false) {
    if (!first && next !== part && !(await confirmLeave(() => dirty()))) return;
    part = next;
    if (!first) setQuery({ [param]: part.id, item: null, page: param === "page" ? part.id : null, at: null });
    dirty = () => false;
    setDirtyCheck(() => dirty());
    ctx.setActions([]);
    drawTabs();
    const my = ++seq;
    clear(body).append(spinner());
    // Drawn into a detached host, then swapped in: the spinner disappears as soon as the part is ready.
    const host = h("div", { class: "c-body" });
    try {
      await part.mount(host, {
        ctx, state,
        setActions: (n) => my === seq && ctx.setActions(n),
        setDirty: (fn) => { if (my === seq) dirty = fn; },
        goToTab: () => navigate("/store/design?page=everywhere&at=trust-strip"), // the one place a section editor points to
        isCurrent: () => my === seq,
      });
      if (my === seq) clear(body).append(host);
    } catch (err) {
      if (my === seq) clear(body).append(loadErrorBox(err, () => go(part, true)));
    }
  }
  go(part, true);
  return h("div", { class: "c-root" }, sub && h("p", { class: "mu pg-sub" }, sub), parts.length > 1 && tabBar, body);
}

/**
 * Several bodies on one page, one after the other. Only the first one owns the header buttons and the unsaved-changes guard; the others get
 * an env (and a ctx) that cannot touch them. A body that fails shows its own error and retry, and leaves the rest of the page working.
 */
export const stack = (...mounts) => async (host, env) => {
  for (const [i, m] of mounts.entries()) {
    const box = h("div", { class: "c-body" });
    host.append(box);
    const none = () => {};
    const own = i === 0 ? env : { ...env, ctx: { ...env.ctx, setActions: none, setTitle: none }, setActions: none, setDirty: none };
    const draw = async () => { clear(box); try { await m(box, own); } catch (err) { clear(box).append(loadErrorBox(err, draw)); } };
    await draw();
  }
};
