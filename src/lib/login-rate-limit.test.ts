import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The credential sign-in throttle (`authorize()` in auth.ts checks it before
 * bcrypt). Its store is module state, so each test loads a fresh copy and
 * drives the clock with fake timers. Addresses and IPs are made up.
 */

type Limiter = typeof import("@/lib/login-rate-limit");

const MINUTE = 60_000;
const MAX_FAILURES = 8;
const WINDOW_MS = 15 * MINUTE;
const LOCKOUT_MS = 15 * MINUTE;

let rl: Limiter;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-03-02T15:00:00Z"));
  vi.resetModules();
  rl = await import("@/lib/login-rate-limit");
});

afterEach(() => {
  vi.useRealTimers();
});

function fail(key: string, times: number): void {
  for (let i = 0; i < times; i++) rl.recordLoginFailure(key);
}

describe("lockout", () => {
  const KEY = "203.0.113.9:clerk@example.org";

  it("starts unlocked", () => {
    expect(rl.isLoginLocked(KEY)).toBe(false);
  });

  it("stays open one failure short of the limit", () => {
    fail(KEY, MAX_FAILURES - 1);
    expect(rl.isLoginLocked(KEY)).toBe(false);
  });

  it("locks on the eighth failure inside the window", () => {
    fail(KEY, MAX_FAILURES);
    expect(rl.isLoginLocked(KEY)).toBe(true);
  });

  it("stays locked until the lockout has run its course, then reopens", () => {
    fail(KEY, MAX_FAILURES);
    vi.advanceTimersByTime(LOCKOUT_MS - 1);
    expect(rl.isLoginLocked(KEY)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(rl.isLoginLocked(KEY)).toBe(false);
  });

  // Tripping the lock spends the failures that tripped it, so a reopened
  // bucket gets a full fresh allowance rather than relocking on one miss.
  it("gives a full allowance again after a lockout expires", () => {
    fail(KEY, MAX_FAILURES);
    vi.advanceTimersByTime(LOCKOUT_MS);
    fail(KEY, MAX_FAILURES - 1);
    expect(rl.isLoginLocked(KEY)).toBe(false);
    fail(KEY, 1);
    expect(rl.isLoginLocked(KEY)).toBe(true);
  });

  it("is cleared at once by a successful sign-in", () => {
    fail(KEY, MAX_FAILURES);
    rl.clearLoginFailures(KEY);
    expect(rl.isLoginLocked(KEY)).toBe(false);
  });

  it("forgets earlier failures on success, so the count starts over", () => {
    fail(KEY, MAX_FAILURES - 1);
    rl.clearLoginFailures(KEY);
    fail(KEY, MAX_FAILURES - 1);
    expect(rl.isLoginLocked(KEY)).toBe(false);
  });
});

describe("sliding window", () => {
  const KEY = "198.51.100.4:board@example.org";

  it("does not count failures older than the window", () => {
    fail(KEY, MAX_FAILURES - 1);
    vi.advanceTimersByTime(WINDOW_MS);
    fail(KEY, 1);
    expect(rl.isLoginLocked(KEY)).toBe(false);
  });

  it("counts failures spread across the window", () => {
    for (let i = 0; i < MAX_FAILURES; i++) {
      rl.recordLoginFailure(KEY);
      vi.advanceTimersByTime(MINUTE);
    }
    expect(rl.isLoginLocked(KEY)).toBe(true);
  });

  it("slides: only the failures still inside the window count", () => {
    // Four early, then four more 10 minutes later: eight in all, but the
    // first four age out before the last arrives.
    fail(KEY, 4);
    vi.advanceTimersByTime(10 * MINUTE);
    fail(KEY, 3);
    vi.advanceTimersByTime(5 * MINUTE);
    fail(KEY, 1);
    expect(rl.isLoginLocked(KEY)).toBe(false);
  });
});

describe("buckets", () => {
  // The lock is per IP+email: an attacker guessing a victim's password from
  // their own host must not lock the victim out from theirs.
  it("locking one IP+email leaves the same email from another IP open", () => {
    const attacker = rl.loginRateLimitKey("203.0.113.66", "clerk@example.org");
    const victim = rl.loginRateLimitKey("198.51.100.7", "clerk@example.org");
    fail(attacker, MAX_FAILURES);
    expect(rl.isLoginLocked(attacker)).toBe(true);
    expect(rl.isLoginLocked(victim)).toBe(false);
  });

  it("locking one email leaves another email from the same IP open", () => {
    const a = rl.loginRateLimitKey("203.0.113.66", "a@example.org");
    const b = rl.loginRateLimitKey("203.0.113.66", "b@example.org");
    fail(a, MAX_FAILURES);
    expect(rl.isLoginLocked(b)).toBe(false);
  });

  it("survives the periodic cleanup while still locked", () => {
    const key = rl.loginRateLimitKey("203.0.113.66", "a@example.org");
    const other = rl.loginRateLimitKey("192.0.2.1", "z@example.org");
    rl.recordLoginFailure(other); // first sweep runs here
    vi.advanceTimersByTime(MINUTE);
    fail(key, MAX_FAILURES); // locked until one minute past the next sweep
    // A failure a full window after the first sweep runs the next one, which
    // drops empty buckets — but not one whose lock is still running.
    vi.advanceTimersByTime(WINDOW_MS - MINUTE);
    rl.recordLoginFailure(other);
    expect(rl.isLoginLocked(key)).toBe(true);
  });
});

describe("loginRateLimitKey", () => {
  // Otherwise "Clerk@Example.org" would be a fresh bucket for the same account.
  it("folds the email's case so case variants share one bucket", () => {
    expect(rl.loginRateLimitKey("203.0.113.9", "Clerk@Example.ORG")).toBe(
      rl.loginRateLimitKey("203.0.113.9", "clerk@example.org")
    );
  });

  it("keys on both the IP and the email", () => {
    expect(rl.loginRateLimitKey("203.0.113.9", "clerk@example.org")).toBe(
      "203.0.113.9:clerk@example.org"
    );
  });
});

describe("clientIpFromHeaders", () => {
  function headers(map: Record<string, string>) {
    return { get: (name: string) => map[name.toLowerCase()] ?? null };
  }

  it("prefers the platform's x-real-ip", () => {
    expect(
      rl.clientIpFromHeaders(
        headers({ "x-real-ip": " 203.0.113.9 ", "x-forwarded-for": "10.0.0.1, 198.51.100.2" })
      )
    ).toBe("203.0.113.9");
  });

  // The left-most hop is whatever the client sent; only the right-most was
  // appended by infrastructure we trust. Taking the first would let an
  // attacker rotate a fake IP per request and never trip the lock.
  it("falls back to the right-most x-forwarded-for hop, never the client-supplied first", () => {
    expect(
      rl.clientIpFromHeaders(headers({ "x-forwarded-for": "1.2.3.4, 10.0.0.1, 198.51.100.2" }))
    ).toBe("198.51.100.2");
  });

  it("ignores empty hops and whitespace", () => {
    expect(rl.clientIpFromHeaders(headers({ "x-forwarded-for": "1.2.3.4, 198.51.100.2 , ," }))).toBe(
      "198.51.100.2"
    );
  });

  it("treats a blank x-real-ip as absent", () => {
    expect(
      rl.clientIpFromHeaders(headers({ "x-real-ip": "  ", "x-forwarded-for": "198.51.100.2" }))
    ).toBe("198.51.100.2");
  });

  it("answers 'unknown' when neither header is present", () => {
    expect(rl.clientIpFromHeaders(headers({}))).toBe("unknown");
  });
});
