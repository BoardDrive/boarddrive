import { describe, expect, it } from "vitest";
import { AccessDenied, CallbackRouteError } from "@auth/core/errors";
import { isLoggedSignInRefusal } from "./auth-log";

describe("isLoggedSignInRefusal", () => {
  it("is true when the signIn callback returned false (deny() already logged it)", () => {
    expect(isLoggedSignInRefusal(new AccessDenied("AccessDenied"))).toBe(true);
  });

  it("is false when the signIn callback threw, so the real error still reaches Sentry", () => {
    const thrown = new AccessDenied(new Error("connection terminated"));
    expect(isLoggedSignInRefusal(thrown)).toBe(false);
  });

  it("is false for other Auth.js errors", () => {
    const err = new CallbackRouteError("unexpected iss");
    expect(isLoggedSignInRefusal(err)).toBe(false);
    expect(isLoggedSignInRefusal(new Error("AccessDenied"))).toBe(false);
  });
});
