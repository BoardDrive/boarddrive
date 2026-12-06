/**
 * Who to put on a settings-audit row for the current request.
 *
 * Separate from `settings-audit-server.ts` on purpose: this reads the Auth.js
 * session, and the writer is also called from billing webhooks and scripts
 * that have no session and must not pull the auth module into their imports.
 */
import { auth } from "@/lib/auth";
import type { AuthenticatedUser } from "@/lib/api-auth";
import type { SettingsActor } from "@/lib/settings-audit";

/**
 * An impersonated session carries the target's identity as `user`, so the real
 * person is read from the session's `impersonator`; the target goes in
 * `actingAsLabel`. Never throws: an unreadable session falls back to the
 * authenticated user.
 */
export async function resolveSettingsActor(user: AuthenticatedUser): Promise<SettingsActor> {
  const self = user.email || user.name || null;
  try {
    const session = await auth();
    const impersonator = session?.user?.impersonator;
    if (impersonator) {
      return {
        userId: impersonator.id ?? null,
        label: impersonator.email || impersonator.name || null,
        actingAsLabel: self,
      };
    }
  } catch (err) {
    console.error("[settings-audit] could not read session for actor:", err);
  }
  return { userId: user.id, label: self, actingAsLabel: null };
}
