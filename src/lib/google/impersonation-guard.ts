import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";

/**
 * A person's own Google Drive grant belongs to that person. During
 * impersonation `requireAuth()` reports the TARGET as the user, so a route that
 * then fetched `getValidAccessToken(user.id)` would read — or hand to the
 * browser — the target's live Drive token, and the impersonator could browse
 * that person's files within the scope they granted.
 *
 * Routes that use a user's token refuse while the session is an impersonation.
 * Returns the 403 to send, or null when it is fine to go on. (`connect-drive`
 * makes the same check inline, for a related reason.)
 */
export async function refuseDriveGrantWhileImpersonating(): Promise<NextResponse | null> {
  const session = await auth();
  if (!session?.user?.impersonator) return null;
  return NextResponse.json(
    { error: "Google Drive access isn't available while you are acting as someone else." },
    { status: 403 }
  );
}
