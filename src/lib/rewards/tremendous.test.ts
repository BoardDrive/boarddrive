import { describe, expect, it, vi } from "vitest";
import {
  TREMENDOUS_PRODUCTION_URL,
  TREMENDOUS_SANDBOX_URL,
  createTremendousOrder,
  tremendousBaseUrl,
} from "./tremendous";

const input = {
  apiKey: "TEST_abc",
  fundingSourceId: "FUND1",
  campaignId: "CAMP1",
  externalId: "reward-uuid",
  amountCents: 2500,
  recipient: { name: "Pat Lee", email: "pat@district.org" },
};

describe("tremendous", () => {
  it("sends a TEST_ key to the sandbox and anything else to production", () => {
    expect(tremendousBaseUrl("TEST_x")).toBe(TREMENDOUS_SANDBOX_URL);
    expect(tremendousBaseUrl("PROD_x")).toBe(TREMENDOUS_PRODUCTION_URL);
  });

  it("orders one emailed reward keyed by our reward id", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ order: { id: "ORD1", status: "EXECUTED" } }), { status: 201 })
    );
    const res = await createTremendousOrder(input, fetchImpl as unknown as typeof fetch);
    expect(res).toEqual({ orderId: "ORD1", status: "EXECUTED" });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${TREMENDOUS_SANDBOX_URL}/orders`);
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer TEST_abc");
    expect(JSON.parse(init.body as string)).toEqual({
      external_id: "reward-uuid",
      payment: { funding_source_id: "FUND1" },
      reward: {
        campaign_id: "CAMP1",
        value: { denomination: 25, currency_code: "USD" },
        recipient: { name: "Pat Lee", email: "pat@district.org" },
        delivery: { method: "EMAIL" },
      },
    });
  });

  it("throws Tremendous' own message on a refusal", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ errors: { message: "Insufficient funds" } }), { status: 400 })
    );
    await expect(createTremendousOrder(input, fetchImpl as unknown as typeof fetch)).rejects.toThrow(
      "Insufficient funds"
    );
  });
});
