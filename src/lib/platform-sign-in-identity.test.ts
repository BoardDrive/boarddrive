import { describe, expect, it } from "vitest";
import {
  googleSignInIsPlatformAdmin,
  platformAddressAtDoor,
  resolvesToPlatformAdmin,
  verifiedGoogleEmail,
} from "./platform-admin";

/**
 * One operator, one Google account, two identities: a district SUPERUSER whose
 * `users.email` is also PLATFORM_ADMIN_EMAIL. Deciding between them from the
 * address alone handed back PLATFORM_ADMIN at every door, including their own
 * district's — and the proxy bounces a PLATFORM_ADMIN session off every
 * protected district page to /platform/tenants, so the district they actually
 * wanted was unreachable without signing out.
 *
 * So the rule these pin is: the DOOR decides. `districtMemberId` is set only
 * when a login tenant was bound (the proxy sets bd-login-tenant on
 * /{slug}/login and clears it on the platform path) and only from a row that
 * existed before the sign-in — never one the sign-in itself created.
 *
 * The direction that matters is the one that must stay impossible: a district
 * row is tenant-controlled data, so it may only ever NARROW a session. Nothing
 * here turns a member row into PLATFORM_ADMIN.
 */
describe("resolvesToPlatformAdmin", () => {
  it("gives the district session when the platform address signs in at a district door", () => {
    expect(
      resolvesToPlatformAdmin({
        providerUserIsPlatformAdmin: false,
        googleEmailIsPlatformAdmin: true,
        districtMemberId: "member-1",
      })
    ).toBe(false);
  });

  it("still gives the platform admin at the platform door (no login tenant, no member row)", () => {
    expect(
      resolvesToPlatformAdmin({
        providerUserIsPlatformAdmin: false,
        googleEmailIsPlatformAdmin: true,
        districtMemberId: null,
      })
    ).toBe(true);
  });

  it("keeps the platform admin at a district door where they are not a member", () => {
    // No row to narrow to — the alternative would be no session at all.
    expect(
      resolvesToPlatformAdmin({
        providerUserIsPlatformAdmin: true,
        googleEmailIsPlatformAdmin: false,
        districtMemberId: null,
      })
    ).toBe(true);
  });

  it("lets a district member row override even the credentials platform identity", () => {
    expect(
      resolvesToPlatformAdmin({
        providerUserIsPlatformAdmin: true,
        googleEmailIsPlatformAdmin: true,
        districtMemberId: "member-1",
      })
    ).toBe(false);
  });

  it("never turns an ordinary district sign-in into the platform admin", () => {
    for (const districtMemberId of [null, "member-1"]) {
      expect(
        resolvesToPlatformAdmin({
          providerUserIsPlatformAdmin: false,
          googleEmailIsPlatformAdmin: false,
          districtMemberId,
        })
      ).toBe(false);
    }
  });
});

/**
 * The escalation these pin shut: a district SUPERUSER (anyone, via self-serve
 * signup) creates a member row with email = PLATFORM_ADMIN_EMAIL and
 * secondaryEmail = their own Gmail, then signs in with that Gmail. Auth.js
 * resolves the Gmail to the row by its secondary address and hands `jwt` the
 * ROW — whose primary address read as the platform admin's. The decision now
 * takes only what Google verified, and has no input for the row's address.
 */
describe("googleSignInIsPlatformAdmin", () => {
  const adminEmail = "admin@district.example";

  it("is false for the secondary-email attack: Google verified the attacker's own address", () => {
    const googleProfile = { email: "attacker@gmail.com", email_verified: true };
    // The linked row's primary email is PLATFORM_ADMIN_EMAIL — and it does not matter.
    const linkedRow = { email: adminEmail, secondaryEmail: "attacker@gmail.com" };
    expect(linkedRow.email).toBe(adminEmail);
    expect(
      googleSignInIsPlatformAdmin({
        provider: "google",
        verifiedGoogleEmail: verifiedGoogleEmail(googleProfile),
        adminEmail,
      })
    ).toBe(false);
  });

  it("is true only when Google itself verified PLATFORM_ADMIN_EMAIL", () => {
    expect(
      googleSignInIsPlatformAdmin({
        provider: "google",
        verifiedGoogleEmail: verifiedGoogleEmail({ email: "Admin@District.Example", email_verified: true }),
        adminEmail,
      })
    ).toBe(true);
  });

  it("is false when Google did not verify the address, even if it is the admin's", () => {
    for (const email_verified of [false, undefined, null, "true"]) {
      expect(
        googleSignInIsPlatformAdmin({
          provider: "google",
          verifiedGoogleEmail: verifiedGoogleEmail({ email: adminEmail, email_verified }),
          adminEmail,
        })
      ).toBe(false);
    }
  });

  it("is false for any provider but Google, and with no admin configured", () => {
    expect(googleSignInIsPlatformAdmin({ provider: "resend", verifiedGoogleEmail: adminEmail, adminEmail })).toBe(false);
    expect(googleSignInIsPlatformAdmin({ provider: "credentials", verifiedGoogleEmail: adminEmail, adminEmail })).toBe(false);
    expect(googleSignInIsPlatformAdmin({ provider: "google", verifiedGoogleEmail: adminEmail, adminEmail: null })).toBe(false);
    expect(googleSignInIsPlatformAdmin({ provider: "google", verifiedGoogleEmail: null, adminEmail })).toBe(false);
  });
});

describe("verifiedGoogleEmail", () => {
  it("returns the lowercased address only when email_verified is literally true", () => {
    expect(verifiedGoogleEmail({ email: " Jo@X.org ", email_verified: true })).toBe("jo@x.org");
    expect(verifiedGoogleEmail({ email: "jo@x.org", email_verified: false })).toBeNull();
    expect(verifiedGoogleEmail({ email: "jo@x.org" })).toBeNull();
    expect(verifiedGoogleEmail({ email_verified: true })).toBeNull();
    expect(verifiedGoogleEmail(null)).toBeNull();
    expect(verifiedGoogleEmail("jo@x.org")).toBeNull();
  });
});

/**
 * The fallback that put an operator in /platform without asking: a district
 * door whose database could not be read used to hand back PLATFORM_ADMIN (a
 * 45-day session every district page then bounced to /platform). The rule now
 * is that a district door yields the district, a refusal, or — only where the
 * address has no row there — the platform admin.
 */
describe("platformAddressAtDoor", () => {
  it("gives the platform session at the platform door", () => {
    for (const lookup of ["member", "not_member", "unavailable"] as const) {
      expect(platformAddressAtDoor({ districtBound: false, lookup })).toBe("platform");
    }
  });

  it("gives the district session at a district door where they are a member", () => {
    expect(platformAddressAtDoor({ districtBound: true, lookup: "member" })).toBe("district");
  });

  it("refuses, never falls back to platform, when the district cannot be read", () => {
    expect(platformAddressAtDoor({ districtBound: true, lookup: "unavailable" })).toBe("deny");
  });

  it("keeps the platform admin at a district door with no row for them", () => {
    expect(platformAddressAtDoor({ districtBound: true, lookup: "not_member" })).toBe("platform");
  });
});
