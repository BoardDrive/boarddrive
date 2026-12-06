/**
 * Tremendous (gift cards) — the one call the help-video gift card makes:
 * create an order that emails one person one reward.
 *
 * `external_id` is set to our reward row id. Tremendous treats it as an
 * idempotency key: a repeated create with the same value returns the order
 * already made (201) instead of making another, so a double-clicked Send or a
 * retry after a timeout cannot pay twice.
 *
 * A key beginning `TEST_` is a sandbox key and goes to the sandbox host;
 * anything else goes to production. Picking the host from the key means a
 * sandbox key can never move real money and a live key never hits the sandbox.
 */

export const TREMENDOUS_SANDBOX_URL = "https://testflight.tremendous.com/api/v2";
export const TREMENDOUS_PRODUCTION_URL = "https://www.tremendous.com/api/v2";

export function tremendousBaseUrl(apiKey: string): string {
  return apiKey.startsWith("TEST_") ? TREMENDOUS_SANDBOX_URL : TREMENDOUS_PRODUCTION_URL;
}

interface TremendousOrderInput {
  apiKey: string;
  fundingSourceId: string;
  campaignId: string;
  externalId: string;
  amountCents: number;
  recipient: { name: string; email: string };
}

interface TremendousOrderResult {
  orderId: string;
  status: string;
}

function buildOrderBody(input: TremendousOrderInput) {
  return {
    external_id: input.externalId,
    payment: { funding_source_id: input.fundingSourceId },
    reward: {
      campaign_id: input.campaignId,
      value: { denomination: input.amountCents / 100, currency_code: "USD" },
      recipient: { name: input.recipient.name, email: input.recipient.email },
      delivery: { method: "EMAIL" },
    },
  };
}

export async function createTremendousOrder(
  input: TremendousOrderInput,
  fetchImpl: typeof fetch = fetch
): Promise<TremendousOrderResult> {
  const res = await fetchImpl(`${tremendousBaseUrl(input.apiKey)}/orders`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(buildOrderBody(input)),
  });
  const json = (await res.json().catch(() => ({}))) as {
    order?: { id?: string; status?: string };
    errors?: { message?: string };
  };
  if (!res.ok || !json.order?.id) {
    throw new Error(json.errors?.message || `Tremendous answered ${res.status}`);
  }
  return { orderId: json.order.id, status: json.order.status ?? "UNKNOWN" };
}
