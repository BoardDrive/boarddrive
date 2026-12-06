import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearResendSenderCache,
  resendDefaultFrom,
  senderFromDomains,
  withResendDefaultFrom,
} from "./resend-sender";

/**
 * Resend installed from the Vercel Marketplace brings only RESEND_API_KEY; the
 * sender comes from the domain verified there.
 */

describe("senderFromDomains", () => {
  it("uses boarddrive@ the oldest verified domain", () => {
    expect(
      senderFromDomains([
        { name: "pending.org", status: "pending", created_at: "2026-01-01" },
        { name: "newer.k12.il.us", status: "verified", created_at: "2026-06-01" },
        { name: "Mail.District.org", status: "verified", created_at: "2026-03-01" },
      ])
    ).toBe("BoardDrive <boarddrive@mail.district.org>");
  });

  it("is null with no verified domain", () => {
    expect(senderFromDomains([{ name: "x.org", status: "failed" }])).toBeNull();
    expect(senderFromDomains([])).toBeNull();
  });
});

describe("withResendDefaultFrom", () => {
  let calls = 0;
  let response: () => Response;
  beforeEach(() => {
    clearResendSenderCache();
    calls = 0;
    response = () => Response.json({ data: [{ name: "district.org", status: "verified" }] });
    vi.stubGlobal("fetch", async () => {
      calls++;
      return response();
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("fills a blank sender when Resend is the provider", async () => {
    const out = await withResendDefaultFrom({ emailFrom: "", resendApiKey: "re_x" });
    expect(out.emailFrom).toBe("BoardDrive <boarddrive@district.org>");
  });

  it("never replaces a typed sender", async () => {
    const out = await withResendDefaultFrom({ emailFrom: "Board <clerk@d.org>", resendApiKey: "re_x" });
    expect(out.emailFrom).toBe("Board <clerk@d.org>");
    expect(calls).toBe(0);
  });

  it("leaves other providers alone", async () => {
    const out = await withResendDefaultFrom({ emailProvider: "smtp", resendApiKey: "re_x", emailFrom: null });
    expect(out.emailFrom).toBeNull();
    expect(calls).toBe(0);
  });

  it("stays unset for a sending-only key", async () => {
    response = () => Response.json({ name: "restricted_api_key" }, { status: 401 });
    const out = await withResendDefaultFrom({ resendApiKey: "re_x", emailFrom: undefined as string | undefined });
    expect(out.emailFrom).toBeUndefined();
  });

  it("asks Resend once per key while cached", async () => {
    await resendDefaultFrom("re_x");
    await Promise.all([resendDefaultFrom("re_x"), resendDefaultFrom("re_x")]);
    expect(calls).toBe(1);
  });
});
