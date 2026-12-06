import { describe, expect, it } from "vitest";
import { analyticsBeforeSend, sanitizeAnalyticsUrl } from "./analytics-privacy";

describe("sanitizeAnalyticsUrl", () => {
  const TOKEN = "a".repeat(64);

  it("reports nothing for the emailed-link page, with or without a slug", () => {
    expect(sanitizeAnalyticsUrl(`https://app.example/auth/link?token=${TOKEN}&email=a%40x.org`)).toBeNull();
    expect(sanitizeAnalyticsUrl(`https://app.example/acme/auth/link?token=${TOKEN}&email=a%40x.org`)).toBeNull();
    expect(sanitizeAnalyticsUrl(`/acme/auth/link?token=${TOKEN}`)).toBeNull();
  });

  it("reports nothing for OAuth and auth API pages", () => {
    expect(sanitizeAnalyticsUrl("https://app.example/acme/oauth/consent?client_id=c&code_challenge=x")).toBeNull();
    expect(sanitizeAnalyticsUrl("https://app.example/api/auth/callback/resend?token=t")).toBeNull();
  });

  it("strips credential parameters from any other page and keeps the rest", () => {
    expect(sanitizeAnalyticsUrl("https://app.example/acme/meetings/1?token=t&view=board&email=a%40x.org")).toBe(
      "https://app.example/acme/meetings/1?view=board"
    );
    expect(sanitizeAnalyticsUrl("/acme/dashboard?code=abc&tab=2")).toBe("/acme/dashboard?tab=2");
  });

  it("leaves an ordinary URL untouched, byte for byte", () => {
    for (const u of ["https://app.example/acme/archive?q=budget%20vote", "/signup?utm_source=mail", "https://app.example/"]) {
      expect(sanitizeAnalyticsUrl(u)).toBe(u);
    }
  });

  it("does not mistake a path that merely contains the word", () => {
    expect(sanitizeAnalyticsUrl("https://app.example/acme/authors")).toBe("https://app.example/acme/authors");
    expect(sanitizeAnalyticsUrl("https://app.example/acme/meetings/oauth-notes")).toBe(
      "https://app.example/acme/meetings/oauth-notes"
    );
  });

  it("reports nothing for a URL it cannot parse", () => {
    expect(sanitizeAnalyticsUrl("http://[::bad")).toBeNull();
  });
});

describe("analyticsBeforeSend", () => {
  it("drops the event or returns it with a clean url, keeping its other fields", () => {
    expect(analyticsBeforeSend({ type: "pageview" as const, url: "/acme/auth/link?token=t" })).toBeNull();
    expect(analyticsBeforeSend({ type: "vital" as const, url: "/acme/x?token=t", route: "/[slug]/x" })).toEqual({
      type: "vital",
      url: "/acme/x",
      route: "/[slug]/x",
    });
  });
});
