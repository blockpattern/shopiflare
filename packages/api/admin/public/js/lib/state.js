// Session state shared by screens. `me` = { email, role }, `store` = public store config (name, currencies, allowed countries).
import { api } from "./api.js";
export const state = { me: null, store: null, badges: {} };
export async function boot() {
  const [me, store] = await Promise.all([api.get("/api/admin/me"), fetch("/api/store").then((r) => r.json())]);
  state.me = me;
  state.store = store;
  return state;
}
/** Whether the store has a supplier that takes DSers files. Without one nothing in the admin speaks of DSers. */
export const usesDsers = () => !state.me || state.me.dsers !== false;
export const isOwner = () => state.me && state.me.role === "owner";
export const currencySymbol = (code) => ((state.store && state.store.currencies.find((c) => c.currency === code)) || {}).symbol || code + " ";
