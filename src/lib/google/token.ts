import { getTenantDb } from "@/lib/db/tenant-db";
import { accounts } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";

// Deduplicates concurrent token refresh requests for the same user.
// Without this, parallel API calls for the same user could all trigger
// separate refresh requests, wasting quota and causing race conditions.
const refreshLocks = new Map<string, Promise<string>>();

/**
 * Returns a valid Google OAuth access token for the given user.
 * Refreshes the token if it has expired. Accounts live in each tenant's own
 * database — pass tenantId explicitly outside request context (cron, EE
 * workflow steps).
 */
export async function getValidAccessToken(userId: string, tenantId?: string): Promise<string> {
  const db = await getTenantDb(tenantId);
  const account = await db.query.accounts.findFirst({
    where: and(eq(accounts.userId, userId), eq(accounts.provider, "google")),
  });

  if (!account?.access_token) {
    throw new Error("No Google account linked");
  }

  // Check if the token is still valid (with 60s buffer)
  const now = Math.floor(Date.now() / 1000);
  if (account.expires_at && account.expires_at > now + 60) {
    return account.access_token;
  }

  // Token expired — refresh it
  if (!account.refresh_token) {
    throw new Error(
      "Google token expired and no refresh token available. Please sign out and sign back in."
    );
  }

  // Return existing refresh promise if one is already in flight for this user
  const existing = refreshLocks.get(userId);
  if (existing) return existing;

  const refreshPromise = (async () => {
    try {
      const res = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: (await (await import("@/lib/settings")).getPlatformSetting("googleClientId")) ?? "",
          client_secret: (await (await import("@/lib/settings")).getPlatformSetting("googleClientSecret")) ?? "",
          refresh_token: account.refresh_token!,
          grant_type: "refresh_token",
        }),
      });

      if (!res.ok) {
        const err = await res.text();
        throw new Error(`Failed to refresh Google token: ${err}`);
      }

      const data = await res.json();

      // Persist the new token
      await db
        .update(accounts)
        .set({
          access_token: data.access_token,
          expires_at: Math.floor(Date.now() / 1000) + data.expires_in,
        })
        .where(
          and(eq(accounts.provider, "google"), eq(accounts.userId, userId))
        );

      return data.access_token as string;
    } finally {
      refreshLocks.delete(userId);
    }
  })();

  refreshLocks.set(userId, refreshPromise);
  return refreshPromise;
}
