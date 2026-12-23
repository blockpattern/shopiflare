import { closeMovedNote, dismissOnboarding, getOnboardingState, reopenOnboarding } from "../../services/onboarding.ts";
import type { AdminRoute } from "../router.ts";

// Onboarding routes (the welcome and the setup guide). Thin: the service works out the state and writes. Anyone signed in to the admin can
// read the state; only the owner can close or reopen the guide, because it is the same for everyone on the staff.

const P = "/api/admin/onboarding";

export const onboardingRoutes: AdminRoute[] = [
  // `?full=1` asks for the step list even when the guide is dismissed (the Setup guide screen does).
  { method: "GET", path: P, handler: (r) => getOnboardingState(r.env, r.themes, { full: r.url.searchParams.get("full") === "1" }) },
  { method: "POST", path: `${P}/dismiss`, role: "owner", handler: (r) => dismissOnboarding(r.env, r.themes, { actor: r.user.email }) },
  { method: "POST", path: `${P}/moved-note-seen`, role: "owner", handler: (r) => closeMovedNote(r.env) },
  { method: "POST", path: `${P}/reopen`, role: "owner", handler: (r) => reopenOnboarding(r.env, r.themes, { actor: r.user.email }) },
];
