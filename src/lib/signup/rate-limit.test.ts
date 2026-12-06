import { describe, it, expect, beforeEach } from "vitest";
import {
  SIGNUP_PROVISION_LIMIT,
  clientIp,
  resetSignupRateLimits,
  signupRateLimited,
} from "./rate-limit";

describe("signupRateLimited", () => {
  beforeEach(resetSignupRateLimits);

  it("allows the allowance and refuses the next one", () => {
    const limit = { windowMs: 60_000, max: 3 };
    expect(signupRateLimited("k", limit)).toBe(false);
    expect(signupRateLimited("k", limit)).toBe(false);
    expect(signupRateLimited("k", limit)).toBe(false);
    expect(signupRateLimited("k", limit)).toBe(true);
  });

  it("counts successes too — provisioning is the expensive case", () => {
    for (let i = 0; i < SIGNUP_PROVISION_LIMIT.max; i++) {
      expect(signupRateLimited("ip:provision", SIGNUP_PROVISION_LIMIT)).toBe(false);
    }
    expect(signupRateLimited("ip:provision", SIGNUP_PROVISION_LIMIT)).toBe(true);
  });

  it("keys buckets independently", () => {
    const limit = { windowMs: 60_000, max: 1 };
    expect(signupRateLimited("a", limit)).toBe(false);
    expect(signupRateLimited("b", limit)).toBe(false);
    expect(signupRateLimited("a", limit)).toBe(true);
  });
});

describe("clientIp", () => {
  it("prefers x-real-ip, which the client cannot forge", () => {
    const headers = new Headers({
      "x-real-ip": "203.0.113.7",
      "x-forwarded-for": "1.2.3.4, 203.0.113.7",
    });
    expect(clientIp(headers)).toBe("203.0.113.7");
  });

  it("falls back to the LAST forwarded hop, not the attacker-supplied first", () => {
    // A forged first hop would otherwise let one host rotate a fake IP per
    // request and never trip the limiter.
    const headers = new Headers({ "x-forwarded-for": "9.9.9.9, 203.0.113.7" });
    expect(clientIp(headers)).toBe("203.0.113.7");
  });

  it("degrades to a shared bucket rather than no bucket", () => {
    expect(clientIp(new Headers())).toBe("unknown");
  });
});
