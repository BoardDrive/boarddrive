import { describe, expect, it } from "vitest";
import {
  SIGNUP_HANDOFF_COOKIE,
  handoffFromRequest,
  parseSignupHandoff,
} from "./handoff";

const SECRET = "a".repeat(43);

describe("parseSignupHandoff", () => {
  it("splits a well-formed value into slug and secret", () => {
    expect(parseSignupHandoff(`hp115.${SECRET}`)).toEqual({ slug: "hp115", secret: SECRET });
  });

  it("lowercases the slug", () => {
    expect(parseSignupHandoff(`HP115.${SECRET}`)?.slug).toBe("hp115");
  });

  it("refuses anything that is not slug.secret", () => {
    expect(parseSignupHandoff(null)).toBeNull();
    expect(parseSignupHandoff("")).toBeNull();
    expect(parseSignupHandoff(SECRET)).toBeNull();
    expect(parseSignupHandoff(`.${SECRET}`)).toBeNull();
    expect(parseSignupHandoff(`hp115.short`)).toBeNull();
    expect(parseSignupHandoff(`hp115.${SECRET}x`)).toBeNull();
    expect(parseSignupHandoff(`../x.${SECRET}`)).toBeNull();
    expect(parseSignupHandoff(`hp115.${"a".repeat(42)}=`)).toBeNull();
  });
});

describe("handoffFromRequest", () => {
  it("reads the handoff cookie among others", () => {
    const req = new Request("https://example.test/api/auth/callback/signup-handoff", {
      headers: { cookie: `a=1; ${SIGNUP_HANDOFF_COOKIE}=hp115.${SECRET}; b=2` },
    });
    expect(handoffFromRequest(req)).toBe(`hp115.${SECRET}`);
  });

  it("is null without the cookie or a request", () => {
    expect(handoffFromRequest(undefined)).toBeNull();
    expect(handoffFromRequest(new Request("https://example.test/"))).toBeNull();
  });
});
