/**
 * The gate every district-facing billing route opens with.
 *
 * Three things have to be true before a route may touch Stripe, and each fails
 * differently on purpose:
 *
 *   501 — this build has no billing at all. Currently unreachable: the OSS
 *         build machinery that produced a stub with `BILLING_AVAILABLE = false`
 *         was removed (`src/ee/index.ts` now exports it as `true`
 *         unconditionally), so no build in this repo can hit this branch.
 *         Left in place as the correct behavior to restore first if an OSS
 *         build is ever revived — see `src/ee/index.ts` on `BILLING_AVAILABLE`.
 *   503 — billing exists but no Stripe key is configured yet. The ordinary
 *         state of a fresh deployment, and a platform admin's job to fix.
 *   403 — the caller is not a superuser, or 401 unauthenticated.
 *
 * Deliberately not a `requireFeature()` capability: a district on the free
 * tier must be able to reach the page that sells them a paid one, and a
 * plan-gated billing page would be a lock whose key is inside the box.
 */
import { NextResponse } from "next/server";
import { requireRole, type AuthenticatedUser } from "@/lib/api-auth";
import { getTenantId } from "@/lib/tenant";
import { BILLING_AVAILABLE, stripeConfigured } from "@/ee";

type BillingGate =
  | { user: AuthenticatedUser; tenantId: string }
  | { response: NextResponse };

/** True when this build actually ships billing (i.e. is not the OSS stub). */
export function billingAvailable(): boolean {
  return BILLING_AVAILABLE;
}

export async function requireBilling(): Promise<BillingGate> {
  if (!billingAvailable()) {
    return {
      response: NextResponse.json(
        { error: "Billing is not available in this build." },
        { status: 501 }
      ),
    };
  }

  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result;

  if (!(await stripeConfigured())) {
    return {
      response: NextResponse.json(
        { error: "Payments are not set up yet. Contact BoardDrive to enable billing." },
        { status: 503 }
      ),
    };
  }

  const tenantId = await getTenantId();
  if (!tenantId) {
    return {
      response: NextResponse.json(
        { error: "No district context for this request." },
        { status: 400 }
      ),
    };
  }

  return { user: result.user, tenantId };
}

/**
 * The same three checks for the platform-admin side, minus the tenant context
 * (`/platform/*` is deliberately unslugged).
 */
export async function requirePlatformBilling(): Promise<
  { user: AuthenticatedUser } | { response: NextResponse }
> {
  if (!billingAvailable()) {
    return {
      response: NextResponse.json(
        { error: "Billing is not available in this build." },
        { status: 501 }
      ),
    };
  }
  return requireRole("PLATFORM_ADMIN");
}

/**
 * The absolute URL of the district's billing page on this deployment.
 *
 * Built from the app's own configured base URL, never from the request's
 * `Origin`/`Host` headers: these strings become Stripe `success_url` and
 * `return_url` values, and a caller who could set them would have Stripe
 * bounce a signed-in superuser to a site of their choosing straight after a
 * payment. `AUTH_URL` is already the deployment's canonical origin (auto-derived
 * on Vercel, including previews — see src/lib/auth.ts).
 */
export async function billingPageUrl(query = ""): Promise<string> {
  const { getTenantSlug } = await import("@/lib/tenant");
  const base = (process.env.AUTH_URL || "http://localhost:3000").replace(/\/+$/, "");
  const slug = await getTenantSlug();
  // The proxy rewrites /{slug}/… → /… , so the slug has to be in the URL the
  // browser comes back to or a multi-tenant deployment lands nowhere.
  const prefix = slug ? `/${slug}` : "";
  return `${base}${prefix}/admin/settings/billing${query}`;
}

/** Moved to ./upgrade-path.ts, which does not load the `@/ee` barrel; re-exported for existing callers. */
export { upgradePath } from "./upgrade-path";
