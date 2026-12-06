import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  decodeImpersonationCookie,
  encodeImpersonationCookie,
} from "./impersonation";

const SECRET = "test-secret-for-impersonation";

describe("impersonation cookie binding", () => {
  beforeEach(() => {
    process.env.AUTH_SECRET = SECRET;
  });

  afterEach(() => {
    process.env.AUTH_SECRET = SECRET;
  });

  it("round-trips a platform-admin target for the same actor", () => {
    process.env.AUTH_SECRET = SECRET;
    const actor = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const target = "tenant-id:user-id";
    const raw = encodeImpersonationCookie(actor, target);
    expect(decodeImpersonationCookie(raw, actor)).toBe(target);
  });

  it("rejects a cookie presented by a different actor", () => {
    process.env.AUTH_SECRET = SECRET;
    const raw = encodeImpersonationCookie("actor-a", "tenant:user");
    expect(decodeImpersonationCookie(raw, "actor-b")).toBeNull();
  });

  it("rejects an unsigned leftover value (legacy raw ids)", () => {
    process.env.AUTH_SECRET = SECRET;
    expect(decodeImpersonationCookie("tenant-id:user-id", "actor-a")).toBeNull();
    expect(decodeImpersonationCookie("bare-user-id", "actor-a")).toBeNull();
  });

  it("rejects a tampered target", () => {
    process.env.AUTH_SECRET = SECRET;
    const raw = encodeImpersonationCookie("actor-a", "tenant:user");
    const parts = raw.split("|");
    parts[1] = "other-tenant:other-user";
    expect(decodeImpersonationCookie(parts.join("|"), "actor-a")).toBeNull();
  });

  it("is keyed by AUTH_SECRET", () => {
    process.env.AUTH_SECRET = SECRET;
    const raw = encodeImpersonationCookie("actor-a", "tenant:user");
    process.env.AUTH_SECRET = "a-different-secret";
    expect(decodeImpersonationCookie(raw, "actor-a")).toBeNull();
  });
});
