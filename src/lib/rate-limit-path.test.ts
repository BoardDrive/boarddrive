import { describe, it, expect, afterEach } from "vitest";
import { rateLimitPath, rateLimitTier, TIERS } from "./rate-limit-path";

/**
 * The regression these cover: the proxy classified the raw pathname, so a
 * tenant-slugged API request (`/lhs/api/...` — what every client call looks
 * like) failed the `startsWith("/api/")` test and skipped the limiter, which
 * also sat after the tenant-routing rewrite that returns for those paths.
 */
describe("rateLimitPath", () => {
  afterEach(() => {
    delete process.env.PLATFORM_LOGIN_PATH;
  });

  it("strips a tenant slug so API routes are recognized", () => {
    expect(rateLimitPath("/lhs/api/meetings/abc/agenda-pdf")).toBe(
      "/api/meetings/abc/agenda-pdf"
    );
    expect(rateLimitPath("/school-123/api/help/ask")).toBe("/api/help/ask");
    expect(rateLimitPath("/lhs/api/auth/signin/resend")).toBe(
      "/api/auth/signin/resend"
    );
  });

  it("leaves unslugged paths alone", () => {
    expect(rateLimitPath("/api/help/ask")).toBe("/api/help/ask");
    expect(rateLimitPath("/api/health")).toBe("/api/health");
  });

  it("never strips a reserved first segment", () => {
    for (const p of [
      "/meetings/abc",
      "/admin/settings/meeting",
      "/dashboard/x",
      "/policies/ask",
      "/auth/redirect",
      "/archive/x",
    ]) {
      expect(rateLimitPath(p)).toBe(p);
    }
  });

  it("does not strip the secret platform-login segment", () => {
    process.env.PLATFORM_LOGIN_PATH = "/hq-door/";
    expect(rateLimitPath("/hq-door/api/whatever")).toBe("/hq-door/api/whatever");
  });

  it("leaves single-segment and root paths alone", () => {
    expect(rateLimitPath("/lhs")).toBe("/lhs");
    expect(rateLimitPath("/")).toBe("/");
  });
});

/**
 * Tier assignment. Buckets are keyed on IP, so a district office behind one
 * public address shares every tier — the tight ones must therefore only front
 * routes that abuse uses, never routes staff use in normal work.
 */
describe("rateLimitTier", () => {
  it("puts the magic-link endpoint in its own tightest tier", () => {
    expect(rateLimitTier("/api/auth/signin/resend")).toBe("email");
    // Sending a real email per call is the whole reason this tier is tight.
    expect(TIERS.email.max).toBeLessThanOrEqual(TIERS.auth.max);
  });

  it("gives the Stripe webhook headroom above the default tier", () => {
    expect(rateLimitTier("/api/webhooks/stripe")).toBe("webhook");
    // Every district's billing events share one bucket, so a 429 here delays
    // a paid-for plan rather than inconveniencing one caller.
    expect(TIERS.webhook.max).toBeGreaterThan(TIERS.default.max);
  });

  it("keeps other sign-in actions off the email tier", () => {
    expect(rateLimitTier("/api/auth/signin/google")).toBe("auth");
    expect(rateLimitTier("/api/auth/signout")).toBe("auth");
  });

  it("does not treat a session read as an auth action", () => {
    expect(rateLimitTier("/api/auth/session")).toBe("default");
    expect(rateLimitTier("/api/auth/csrf")).toBe("default");
  });

  it("puts document generators on the pdf tier", () => {
    for (const p of [
      "/api/meetings/abc/agenda-pdf",
      "/api/meetings/abc/summary-pdf",
      "/api/meetings/abc/motion-pdf",
      "/api/meetings/abc/feedback-pdf",
      "/api/meetings/abc/packet",
    ]) {
      expect(rateLimitTier(p)).toBe("pdf");
    }
  });

  it("leaves the cheap packet options read on the default tier", () => {
    expect(rateLimitTier("/api/meetings/abc/packet/options")).toBe("default");
  });

  it("puts provider-billed routes on the ai tier", () => {
    for (const p of [
      "/api/help/ask",
      "/api/policies/ask",
      "/api/meetings/abc/generate-minutes",
      "/api/meetings/abc/generate-summary",
      "/api/meetings/abc/feedback",
      "/api/meetings/abc/podcast-audio",
      "/api/meetings/abc/minutes-file/date-check",
      "/api/summarize",
      "/api/policies/documents/abc/reindex",
      "/api/attachments/abc/ask",
    ]) {
      expect(rateLimitTier(p)).toBe("ai");
    }
  });

  it("keeps the Ask tab's status check off the AI tier", () => {
    // Called on every file open; a school behind one IP shares the AI tier.
    expect(rateLimitTier("/api/attachments/abc/ask/status")).toBe("default");
  });

  it("classifies slug-stripped paths, which is the form it is given", () => {
    expect(rateLimitTier(rateLimitPath("/lhs/api/auth/signin/resend"))).toBe("email");
    expect(rateLimitTier(rateLimitPath("/lhs/api/meetings/abc/agenda-pdf"))).toBe("pdf");
    expect(rateLimitTier(rateLimitPath("/lhs/api/admin/users"))).toBe("admin");
  });

  it("bounds the unauthenticated document path well below ordinary traffic", () => {
    expect(TIERS.pdf.max).toBeLessThan(TIERS.default.max);
  });
});
