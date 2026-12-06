/**
 * Ending the platform admin's self-overlay — the "Open" action's impersonation
 * of their own member row in a district (`/api/platform/open-district`).
 *
 * It is the one impersonation with no banner, so the account dropdown's
 * **Platform Admin** entry is what stands in for one: picking it drops the
 * overlay and lands back on the platform console. Ending an impersonation is
 * allowed for anyone holding one and reverts to the real session the cookie is
 * HMAC-bound to, so there is nothing to confirm — which is why this is a plain
 * helper the menu item can call, rather than something behind a dialog.
 *
 * Split out of platform-admin-switch.tsx so the nav can call it without
 * pulling that component's dialog (and next-auth/react) into the sidebar
 * chunk every user downloads.
 */

/** Where the platform admin lands — the same destination as the platform door. */
export const PLATFORM_HOME = "/platform/tenants";

/**
 * Drop the overlay and go to the platform console. Returns false when the
 * request failed and the caller should surface that; on success it navigates,
 * so nothing after it runs.
 *
 * Full load, not router.push: the session cookie changed, and every server
 * component already rendered for the district session has to be re-fetched.
 */
export async function endSelfOverlay(): Promise<boolean> {
  const res = await fetch("/api/platform/impersonate", { method: "DELETE" }).catch(
    () => null
  );
  if (!res?.ok) return false;
  window.location.href = PLATFORM_HOME;
  return true;
}
