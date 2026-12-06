/**
 * The Stripe webhook — where a completed payment becomes a plan.
 *
 * Signature verification is the whole security model here: the route is
 * necessarily unauthenticated, so `stripeWebhookSecret` is the only thing
 * standing between a stranger and a forged "this district upgraded to Pro".
 * An unconfigured secret therefore REFUSES events rather than trusting them.
 *
 * Every branch funnels into `syncFromSubscription()`, which re-reads the
 * subscription rather than believing the event body — events can arrive out of
 * order, and the last one to land must not win over the current truth.
 */
import type Stripe from "stripe";
import { getPlatformSetting } from "@/lib/settings";
import { requireStripe } from "./stripe";
import { syncFromSubscription } from "./subscriptions";

export interface WebhookResult {
  status: number;
  body: { received: true; type: string } | { error: string };
}

export async function handleStripeWebhook(
  rawBody: string,
  signature: string | null
): Promise<WebhookResult> {
  const secret = (await getPlatformSetting("stripeWebhookSecret"))?.trim();
  if (!secret) {
    console.error("[/api/webhooks/stripe] no webhook secret configured; refusing event");
    return { status: 503, body: { error: "Webhook secret is not configured." } };
  }
  if (!signature) {
    return { status: 400, body: { error: "Missing Stripe signature." } };
  }

  const stripe = await requireStripe();
  let event: Stripe.Event;
  try {
    // The async form works under both the Node and Edge runtimes; the sync one
    // needs Node's crypto.
    event = await stripe.webhooks.constructEventAsync(rawBody, signature, secret);
  } catch (err) {
    console.error("[/api/webhooks/stripe] signature verification failed:", err);
    return { status: 400, body: { error: "Invalid signature." } };
  }

  try {
    await dispatch(stripe, event);
  } catch (err) {
    console.error(`[/api/webhooks/stripe] handling ${event.type} failed:`, err);
    // 500 asks Stripe to retry. Swallowing it would strand a district on the
    // tier they just paid to leave.
    return { status: 500, body: { error: "Failed to process event." } };
  }

  return { status: 200, body: { received: true, type: event.type } };
}

async function dispatch(stripe: Stripe, event: Stripe.Event): Promise<void> {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      const subscriptionId =
        typeof session.subscription === "string"
          ? session.subscription
          : session.subscription?.id;
      if (!subscriptionId) return;
      const subscription = await stripe.subscriptions.retrieve(subscriptionId);
      // client_reference_id is set by our own Checkout builder, so it is the
      // most reliable link back to the district on a first purchase — the
      // customer may not be on any tenant_billing row yet.
      await syncFromSubscription(subscription, session.client_reference_id ?? undefined);
      return;
    }

    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "customer.subscription.paused":
    case "customer.subscription.resumed": {
      await syncFromSubscription(event.data.object);
      return;
    }

    // A schedule releasing is how a downgrade lands. Stripe also sends a
    // subscription.updated for it, but the schedule event is the one that
    // fires when the phase actually changes.
    case "subscription_schedule.released":
    case "subscription_schedule.updated":
    case "subscription_schedule.canceled": {
      const schedule = event.data.object;
      const subscriptionId =
        typeof schedule.subscription === "string"
          ? schedule.subscription
          : schedule.subscription?.id;
      if (!subscriptionId) return;
      const subscription = await stripe.subscriptions.retrieve(subscriptionId);
      await syncFromSubscription(subscription);
      return;
    }

    case "invoice.paid":
    case "invoice.payment_failed": {
      const invoice = event.data.object as Stripe.Invoice & {
        subscription?: string | Stripe.Subscription | null;
      };
      const subscriptionId =
        typeof invoice.subscription === "string"
          ? invoice.subscription
          : invoice.subscription?.id;
      if (!subscriptionId) return;
      // Picks up the status flip to `past_due` / back to `active`, which is
      // what the district's billing page shows them.
      const subscription = await stripe.subscriptions.retrieve(subscriptionId);
      await syncFromSubscription(subscription);
      return;
    }

    default:
      // Everything else in the account's event stream is none of our business.
      return;
  }
}
