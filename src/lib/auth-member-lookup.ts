import type { Adapter, AdapterUser } from "@auth/core/adapters";
import { eq } from "drizzle-orm";
import type { TenantDatabase } from "./db/tenant-db";
import { users } from "./db/schema";

type MemberByEmail = (email: string) => Promise<AdapterUser | null>;

/**
 * Give the Auth.js adapter the same idea of "this address is a member" that
 * the signIn callback has: a match on `users.email` OR `users.secondaryEmail`.
 *
 * The stock Drizzle adapter's getUserByEmail matches the primary column only.
 * signIn admits a secondary address, so Auth.js then found no row for it in
 * handleLoginOrRegister and fell through to createUser — inserting a bare
 * STAFF row that `users.name NOT NULL` rejected, which failed the sign-in
 * (and burned the one-time magic link). Had the column been nullable it would
 * have succeeded by creating a second, roleless account for an existing
 * member. Resolving the secondary address to the existing row closes both:
 * the member is signed in as themselves and createUser never runs.
 *
 * Primary wins: an address that is one member's primary and another's
 * secondary resolves to the primary owner.
 */
export function withMemberEmailLookup(adapter: Adapter, memberByEmail: MemberByEmail): Adapter {
  return {
    ...adapter,
    getUserByEmail: (email: string) => memberByEmail(email.toLowerCase().trim()),
  };
}

export function tenantMemberByEmail(db: TenantDatabase): MemberByEmail {
  return async (email) => {
    const primary = await db.query.users.findFirst({ where: eq(users.email, email) });
    if (primary) return primary as AdapterUser;
    const secondary = await db.query.users.findFirst({ where: eq(users.secondaryEmail, email) });
    return (secondary as AdapterUser | undefined) ?? null;
  };
}
