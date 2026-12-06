/**
 * The Stripe client, built from platform settings.
 *
 * The secret key is a platform setting (control DB, write-only over HTTP —
 * see `src/lib/platform-secrets.ts`) rather than a tenant one: there is one
 * Stripe account behind the whole fleet, and a district that could set its own
 * key could point its invoices anywhere.
 *
 * `getStripe()` returns null when no key is configured. That is the ordinary
 * state of a fresh deployment, not an error — every caller above this treats
 * it as "billing is not set up yet" and says so, rather than throwing at a
 * district superuser who just wanted to look at the page.
 */
import Stripe from "stripe";
import { getPlatformSetting } from "@/lib/settings";

/**
 * Rebuilt only when the key changes. The client holds a connection pool and an
 * HTTP agent, so constructing one per request is both wasteful and a slow way
 * to leak sockets on a warm serverless instance.
 */
let cached: { key: string; client: Stripe } | null = null;

async function getStripe(): Promise<Stripe | null> {
  const key = (await getPlatformSetting("stripeSecretKey"))?.trim();
  if (!key) return null;
  if (cached?.key === key) return cached.client;
  const client = new Stripe(key, {
    // Named so a district's charge can be traced back to this app in the
    // Stripe dashboard's request log.
    appInfo: { name: "BoardDrive", url: "https://boarddrive.com" },
  });
  cached = { key, client };
  return client;
}

/**
 * The client, or a thrown error. For the internals that only run after a route
 * has already established that billing is configured — see `requireBilling()`
 * in `src/lib/billing/guard.ts`, which is what turns "not configured" into a
 * 503 the district can read.
 */
export async function requireStripe(): Promise<Stripe> {
  const stripe = await getStripe();
  if (!stripe) throw new Error("Stripe is not configured for this deployment.");
  return stripe;
}

export async function stripeConfigured(): Promise<boolean> {
  return (await getStripe()) !== null;
}

/** Test-mode keys start `sk_test_`. Surfaced so the admin UI can say which account it is talking to. */
export async function stripeIsTestMode(): Promise<boolean | null> {
  const key = (await getPlatformSetting("stripeSecretKey"))?.trim();
  if (!key) return null;
  return key.startsWith("sk_test_");
}

/* ── Webhook health ──────────────────────────────────────────────────────── */

export interface StripeWebhookCheck {
  health: "ok" | "warning" | "error" | "unknown";
  detail: string;
}

/**
 * Every event type `dispatch()` in webhook.ts acts on. Kept here rather than
 * imported from there so this check has no dependency on the handler beyond
 * "these are the types we need delivered" — a genuine drift between the two
 * is exactly the kind of thing this check exists to catch by hand.
 */
const REQUIRED_WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
  "subscription_schedule.updated",
  "subscription_schedule.released",
  "subscription_schedule.canceled",
  "invoice.paid",
  "invoice.payment_failed",
] as const;

/** This deployment's own webhook route, from its canonical origin — see `billingPageUrl()` for why `AUTH_URL` and not a request header. */
function ownWebhookUrl(): string | null {
  const base = process.env.AUTH_URL?.trim().replace(/\/+$/, "");
  return base ? `${base}/api/webhooks/stripe` : null;
}

/**
 * Does Stripe actually know how to reach this deployment — not just "is a key
 * saved".
 *
 * `stripeConfigured()` / the `configured` flag on `/api/platform/billing`
 * only ever checked that a secret key string exists in settings. That passes
 * the moment someone pastes a key, whether or not a webhook endpoint was ever
 * created for it, was created in the wrong Stripe mode (endpoints are
 * per-mode — a test-mode endpoint never receives a live event), got disabled,
 * or is missing an event type this app relies on. All four leave a district's
 * payment succeeding in Stripe while `tenants.plan` never moves, silently.
 *
 * This walks the same ground a human would in the Stripe dashboard: the key
 * works, a webhook secret is stored, and Stripe has an *enabled* endpoint
 * pointed at this deployment's own `/api/webhooks/stripe` subscribed to
 * everything `dispatch()` needs. What it cannot do is confirm the stored
 * secret is the *matching* one for that endpoint — Stripe does not hand the
 * signing secret back outside of endpoint creation, so a swapped-in wrong
 * secret only ever surfaces as a signature failure on a real event. The "ok"
 * detail says as much.
 */
export async function checkStripeWebhook(): Promise<StripeWebhookCheck> {
  if (!(await stripeConfigured())) {
    return { health: "unknown", detail: "No Stripe secret key stored yet." };
  }

  let stripe: Stripe;
  try {
    stripe = await requireStripe();
    await stripe.balance.retrieve();
  } catch (err) {
    return {
      health: "error",
      detail: `Stripe rejected the secret key: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const webhookSecret = (await getPlatformSetting("stripeWebhookSecret"))?.trim();
  if (!webhookSecret) {
    return {
      health: "error",
      detail: "No webhook signing secret stored — a purchase can succeed in Stripe while the plan never activates.",
    };
  }

  const expectedUrl = ownWebhookUrl();
  let endpoints: Stripe.WebhookEndpoint[];
  try {
    endpoints = (await stripe.webhookEndpoints.list({ limit: 100 })).data;
  } catch (err) {
    return {
      health: "warning",
      detail: `Key and webhook secret are both stored, but the endpoint list could not be read from Stripe to verify: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }

  const candidates = endpoints.filter((e) => e.url.endsWith("/api/webhooks/stripe"));
  const target = (expectedUrl ? candidates.find((e) => e.url === expectedUrl) : undefined) ?? candidates[0];

  if (!target) {
    const testMode = await stripeIsTestMode();
    return {
      health: "error",
      detail: `No webhook endpoint in Stripe points at ${expectedUrl ?? "this deployment's /api/webhooks/stripe"}. Endpoints are per Stripe mode — make sure one was added while the dashboard was toggled to ${testMode ? "Test" : "Live"} mode, matching this secret key.`,
    };
  }

  if (target.status !== "enabled") {
    return {
      health: "error",
      detail: `The webhook endpoint at ${target.url} is "${target.status}" in Stripe, not enabled.`,
    };
  }

  const enabledEvents: string[] = target.enabled_events;
  const coversAll = enabledEvents.includes("*");
  const missing = coversAll
    ? []
    : REQUIRED_WEBHOOK_EVENTS.filter((needed) => !enabledEvents.includes(needed));
  if (missing.length > 0) {
    return {
      health: "warning",
      detail: `Webhook endpoint at ${target.url} is enabled but not subscribed to: ${missing.join(", ")}.`,
    };
  }

  return {
    health: "ok",
    detail: `Enabled endpoint at ${target.url}, subscribed to every event this app needs. (This confirms the endpoint is registered — it can't confirm the saved signing secret is the matching one, which only a real event proves. If a purchase still doesn't grant a plan, re-copy the secret from this endpoint in Stripe.)`,
  };
}
