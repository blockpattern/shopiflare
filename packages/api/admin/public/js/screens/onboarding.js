// The welcome and the setup guide: one dialog over whatever page the owner is on. The server works out which steps are done from real data
// (GET /api/admin/onboarding); this browser only remembers what it showed, which steps were skipped here and where the owner stopped
// (onboarding-logic.js). Closing it means "finish later": the top bar button, Home, search and the account menu open it again. Endpoints:
//   GET  /api/admin/onboarding[?full=1]   -> { dismissed, dismissedAt, steps: [{ id, title, status, done, summary, facts }] | null, progress }
//   POST /api/admin/onboarding/dismiss    (owner) setup is finished or not wanted: no reminder any more
//   POST /api/admin/onboarding/reopen     (owner) remind again
import { api } from "../lib/api.js";
import { append, clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { pageIsDirty, setOverlayGuard } from "../lib/leave.js";
import { current as address, navigate, redraw } from "../lib/router.js";
import { isOwner } from "../lib/state.js";
import { button, confirmDialog, modal, spinner, toast } from "../lib/ui.js";
import { confirmLeave, loadErrorBox, notice } from "./ops-kit.js";
import { STEP_COPY, STEP_ORDER, currentStepId, displayStatus, loadUi, openStepCount, progressSummary, saveUi, shouldAutoOpen, withSkipped } from "./onboarding-logic.js";
import { movedNote } from "./moved.js";
import { mountStep } from "./onboarding-steps.js";

const storage = (() => { try { return window.localStorage; } catch { return null; } })();
let ui = loadUi(storage);
let data = null;
let dialog = null; // the open guide

const remember = (next) => { ui = { ...ui, ...next }; saveUi(storage, ui); publish(); };
/** Tells the shell how many steps are open (0 hides the top bar button). */
function publish() { window.dispatchEvent(new CustomEvent("admin:badges", { detail: { setupCount: openStepCount(data, ui) } })); }
const ordered = () => ((data && data.steps) || []).slice().sort((a, b) => STEP_ORDER.indexOf(a.id) - STEP_ORDER.indexOf(b.id));

/** Called once when the admin starts (one small query when the guide is closed). Answers whether to open the welcome by itself. */
export async function bootOnboarding(hash) {
  try {
    data = await api.get("/api/admin/onboarding");
  } catch {
    data = null; // the guide is a convenience: never stop the admin from opening
    return false;
  }
  const open = shouldAutoOpen({ state: data, isOwner: isOwner(), ui, hash });
  remember({ autoOpened: ui.autoOpened || open });
  return open;
}

/** "3 of 6" for the top bar button. */
export const setupText = () => { const p = progressSummary(ordered(), ui); return `${p.done} of ${p.total}`; };

/** The card on Home while setup is unfinished. "" when there is nothing to show. */
export function setupCard() {
  const steps = ordered();
  if (!openStepCount(data, ui)) return "";
  const p = progressSummary(steps, ui);
  const next = currentStepId(steps, ui);
  return h("section", { class: "pn ob-card", "aria-labelledby": "ob-card-h" },
    h("div", { class: "grow" }, h("h2", { class: "ph2", id: "ob-card-h" }, "Finish setting up your store"), h("p", { class: "mu" }, `${p.text}. Next: ${STEP_COPY[next].title}.`), bar(p)),
    button("Continue setup", { primary: true, onClick: () => openSetup() }));
}
/** The note about the regrouped menu, for a store that knew the old one. */
export const movedCard = () => movedNote(data);
const bar = (p) => h("div", { class: "ob-bar", role: "progressbar", "aria-label": "Setup progress", "aria-valuemin": "0", "aria-valuemax": String(p.total), "aria-valuenow": String(p.done), "aria-valuetext": p.text }, h("span", { style: { width: `${p.total ? Math.round((p.done / p.total) * 100) : 0}%` } }));

export const closeSetup = () => dialog && dialog.close();

/** Opens the guide: the welcome the first time in this browser, else at `wanted` (a step id) or where the owner left off. */
export async function openSetup(wanted, onClosed) {
  if (dialog) { if (STEP_ORDER.includes(wanted)) dialog.show(wanted); return; }
  let step = null; // { dirty(), save() } of the step on screen
  let id = null;
  let turn = 0;
  let saved = false;
  let busy = false; // saving: nothing can be typed, left or closed until the answer is in
  const owner = isOwner();
  const dirty = () => Boolean(step && step.dirty());
  const main = h("div", { class: "ob-body" });
  const foot = h("div", { class: "ob-foot" });
  const live = h("p", { class: "sr", role: "status", "aria-live": "polite" });
  const m = modal({
    title: "Set up your store", class: "setup-dlg", body: h("div", { style: { display: "contents" } }, main, live), actions: [foot],
    beforeClose: () => !busy && confirmLeave(dirty), // Esc, the X and a click outside: finish later
    onClose: () => {
      dialog = null; step = null; turn++;
      setOverlayGuard(null);
      onClosed && onClosed();
      if (address().path === "/" && !pageIsDirty()) redraw(); // Home shows the new progress
      else if (saved && !pageIsDirty() && /^\/(settings|store|products|marketing)/.test(address().path)) redraw(); // it may show what was just changed
    },
  });
  dialog = { close: m.close, show: (s) => select(s) };
  setOverlayGuard({ dirty, discard: () => { step = null; setTimeout(() => { if (dialog && !step) show(id); }, 0); } }); // still open on the same step: show it clean
  // A link to a page of the admin closes the guide first; the address change itself is guarded like any other.
  m.el.addEventListener("click", async (e) => {
    const a = e.target.closest('a[href^="#/"]');
    if (!a) return;
    e.preventDefault();
    if (!(await confirmLeave(dirty))) return;
    m.close();
    navigate(a.getAttribute("href").slice(1));
  });

  const load = async () => { data = await api.get("/api/admin/onboarding", { full: 1 }); publish(); };
  const post = async (what) => {
    try { await api.post(`/api/admin/onboarding/${what}`); await load(); return true; } catch (err) { toast(err.message || "That did not work", "error"); return false; }
  };

  function welcome() {
    step = null;
    const heading = h("h3", { class: "ob-t", tabindex: "-1" }, "Welcome to your store");
    clear(main).append(h("div", { class: "ob-welcome" }, heading,
      h("p", { class: "ob-lead" }, `This guide takes you through the ${data.steps.length} things a store needs before its first order, from its name to payments.`),
      h("ol", { class: "ob-plan" }, ordered().map((s) => h("li", { class: s.done ? "done" : "" }, STEP_COPY[s.id].title, s.done && h("span", { class: "mu" }, " (done)")))),
      h("p", { class: "ob-lead" }, "You can stop at any point and pick it up again from the Setup button at the top.")));
    clear(foot).append(h("span", { class: "grow" }), button("Look around first", { onClick: () => { remember({ welcomeDone: true }); m.close(); } }), button("Start setup", { primary: true, onClick: () => { remember({ welcomeDone: true }); show(currentStepId(ordered(), ui)); } }));
    heading.focus();
  }

  /** Goes to another step, asking before unsaved edits are dropped. */
  const select = async (to) => { if (!busy && to !== id && (await confirmLeave(dirty))) show(to); };

  async function show(to, focus = true) {
    const steps = ordered();
    const s = steps.find((x) => x.id === to) || steps[0];
    const idx = steps.indexOf(s);
    const my = ++turn;
    id = s.id; step = null;
    remember({ at: s.id });
    const p = progressSummary(steps, ui);
    const st = displayStatus(s, ui);
    const words = { done: "Done", skipped: "Skipped", partial: "In progress", todo: "To do" };
    const list = () => h("ol", { class: "ob-steps" }, steps.map((x, i) => {
      const xs = displayStatus(x, ui);
      return h("li", null, h("button", { type: "button", class: "ob-step", "aria-current": x.id === id ? "step" : undefined, onclick: () => select(x.id) },
        h("span", { class: `ob-dot ${xs}`, "aria-hidden": "true" }, xs === "done" ? icon("check", 14) : String(i + 1)),
        h("span", null, STEP_COPY[x.id].title, h("small", null, words[xs]))));
    }));
    const heading = h("h3", { class: "ob-t", tabindex: "-1" }, STEP_COPY[s.id].title);
    const body = h("div", { class: "ob-form" }, spinner());
    clear(main).append(
      h("div", { class: "ob-prog" }, h("div", { class: "mu" }, `Step ${idx + 1} of ${steps.length} · ${p.done} done`), bar(p)),
      h("div", { class: "ob-layout" },
        h("nav", { "aria-label": "Setup steps" }, list()),
        h("details", { class: "ob-all" }, h("summary", null, "All steps"), list()),
        h("div", { class: "ob-main" },
          data.dismissed && notice(["Setup is marked as finished, so there are no reminders. ", owner && button("Remind me again", { small: true, onClick: async () => { if (await confirmLeave(dirty) && await post("reopen")) show(id); } })], "info"),
          heading, h("p", { class: "ob-why" }, STEP_COPY[s.id].why), body)));
    clear(foot);
    live.textContent = `Step ${idx + 1} of ${steps.length}: ${STEP_COPY[s.id].title}. ${words[st]}.`;
    if (focus || document.activeElement === document.body) heading.focus(); // a redraw removed the button that was pressed
    const refresh = async () => { if (!(await confirmLeave(dirty))) return; try { await load(); } catch (err) { toast(err.message || "Could not refresh", "error"); return; } if (my === turn) show(s.id, false); };
    const host = h("div", { class: "ob-form" });
    let ready = null;
    try { ready = await mountStep(s.id, host, { step: s, owner, refresh }); } catch (err) { if (my === turn) clear(body).append(loadErrorBox(err, () => show(s.id))); }
    if (my !== turn) return;
    if (host.childNodes.length) body.replaceWith(host);
    step = ready;

    const last = idx === steps.length - 1;
    const next = () => show(steps[idx + 1].id);
    const primary = last
      ? button(owner && !data.dismissed ? "Finish setup" : "Close", { primary: true, onClick: () => finish() })
      : button(step && !s.done ? "Save and continue" : "Continue", { primary: true, onClick: async () => {
        if (!step || (s.done && !step.dirty())) return next();
        if (busy) return;
        const lock = (on) => { busy = on; main.inert = on; foot.inert = on; };
        lock(true);
        try {
          const done = await step.save();
          if (done) saved = true;
          if (!done || my !== turn) return;
          await load();
          if (my !== turn) return;
          step = null;
          lock(false);
          if (done === "stay") show(s.id); else next();
        } catch (err) { toast(err.message || "Saved, but the guide could not be refreshed. Try again.", "error"); } finally { if (busy) { lock(false); if (my === turn) (host.querySelector("[aria-invalid],input,textarea,select") || primary).focus(); } }
      } });
    const sync = () => { if (!last && step) primary.textContent = !s.done || step.dirty() ? "Save and continue" : "Continue"; };
    host.addEventListener("input", sync); host.addEventListener("change", sync);
    append(foot, [
      button("Finish later", { class: "ob-later", onClick: async () => { if (await confirmLeave(dirty)) m.close(); } }),
      h("span", { class: "grow" }),
      idx > 0 && button("Back", { onClick: () => select(steps[idx - 1].id) }),
      !s.done && !last && button("Skip", { ariaLabel: `Skip ${STEP_COPY[s.id].title}`, onClick: async () => { if (await confirmLeave(dirty)) { step = null; remember(withSkipped(ui, s.id, true)); next(); } } }),
      primary]);
  }

  async function finish() {
    if (!owner || data.dismissed) return m.close();
    const left = progressSummary(ordered(), ui).total - progressSummary(ordered(), ui).done;
    if (left && !(await confirmDialog({ title: "Finish setup?", message: `${left} ${left === 1 ? "step is" : "steps are"} not done. Finishing hides the reminders; you can open the guide again from the account menu.`, confirmLabel: "Finish setup" }))) return;
    if (await post("dismiss")) { toast("Setup finished. Open the guide again any time from the account menu."); m.close(); }
  }

  main.append(spinner());
  try { await load(); } catch (err) { clear(main).append(loadErrorBox(err, () => { m.close(); openSetup(wanted, onClosed); })); return; }
  if (!dialog) return;
  if (!ui.welcomeDone && !data.dismissed && !STEP_ORDER.includes(wanted)) welcome();
  else { remember({ welcomeDone: true }); show(STEP_ORDER.includes(wanted) ? wanted : currentStepId(ordered(), ui)); }
}
