/**
 * Platform admin impersonation: a PLATFORM_ADMIN can "act as" another user so
 * support and debugging happen with the target's actual permissions and tenant
 * scope. The active impersonation target is stored in an httpOnly cookie which
 * the JWT callback reads on every request to overlay the target's identity
 * onto the session.
 *
 * The role gate happens server-side in the JWT callback, and there are TWO
 * permitted callers — this used to claim only platform admins were honored,
 * which would mislead anyone tightening the wrong branch:
 *
 *   PLATFORM_ADMIN — cookie target is "<tenantId>:<userId>"; the target is
 *     looked up in THAT tenant's database, so impersonation crosses tenants
 *     by design.
 *   SUPERUSER — cookie target is a bare "<userId>", resolved only in the
 *     admin's own tenant, and only for a target below SUPERUSER. A ":"-form
 *     target is ignored outright for these tokens, so a superuser cannot
 *     reach another district by hand-crafting one.
 *
 * The cookie value is HMAC-signed with AUTH_SECRET and bound to the actor's
 * user id, so a leftover cookie after sign-out cannot overlay the next person
 * who signs in on the same browser. Unsigned/legacy values are ignored.
 *
 * The target's role is re-checked both when the cookie is set (the impersonate
 * route) and every time it is read (the JWT callback), so a target promoted
 * after the fact stops being impersonable on the next request. A token whose
 * role is neither of the above honors no cookie at all.
 */
import { cookies } from "next/headers";
import crypto from "node:crypto";

export const IMPERSONATION_COOKIE = "bd-impersonate-user-id";

function impersonationSecret(): string | null {
  return process.env.AUTH_SECRET || null;
}

function signPayload(payload: string, secret: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`impersonate:${payload}`)
    .digest("hex");
}

function signaturesMatch(payload: string, signature: string): boolean {
  const secret = impersonationSecret();
  if (!secret) return false;
  const expected = signPayload(payload, secret);
  if (signature.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  } catch {
    return false;
  }
}

/**
 * Encode `<actorId>|<target>|<hmac>`. `target` is `"<tenantId>:<userId>"` for
 * platform admins and a bare user id for superusers. Neither field may contain `|`.
 */
export function encodeImpersonationCookie(actorId: string, target: string): string {
  if (!actorId || !target || actorId.includes("|") || target.includes("|")) {
    throw new Error("Invalid impersonation cookie fields");
  }
  const secret = impersonationSecret();
  if (!secret) {
    throw new Error("AUTH_SECRET is required to sign impersonation cookies");
  }
  const payload = `${actorId}|${target}`;
  return `${payload}|${signPayload(payload, secret)}`;
}

/**
 * Verify HMAC and actor binding. Returns the target string, or null if the
 * cookie is missing, unsigned, tampered, or bound to a different actor.
 */
export function decodeImpersonationCookie(
  raw: string | null | undefined,
  actorId: string
): string | null {
  if (!raw || !actorId) return null;
  const last = raw.lastIndexOf("|");
  if (last <= 0) return null;
  const payload = raw.slice(0, last);
  const signature = raw.slice(last + 1);
  if (!signature || !signaturesMatch(payload, signature)) return null;
  const sep = payload.indexOf("|");
  if (sep <= 0) return null;
  const actor = payload.slice(0, sep);
  const target = payload.slice(sep + 1);
  if (actor !== actorId || !target) return null;
  return target;
}

export async function readImpersonationCookie(): Promise<string | null> {
  try {
    const store = await cookies();
    const value = store.get(IMPERSONATION_COOKIE)?.value;
    return value && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

export async function setImpersonationCookie(actorId: string, target: string) {
  const store = await cookies();
  store.set(IMPERSONATION_COOKIE, encodeImpersonationCookie(actorId, target), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 8,
  });
}

export async function clearImpersonationCookie() {
  try {
    const store = await cookies();
    store.delete(IMPERSONATION_COOKIE);
  } catch {
    // Cookie store is not mutable in every Auth.js event context; HMAC
    // binding still makes a leftover cookie inert for the next actor.
  }
}
