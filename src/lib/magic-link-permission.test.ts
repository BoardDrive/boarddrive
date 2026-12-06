import { describe, expect, it } from "vitest";
import { canSendMagicLink } from "./permissions";
import type { Role } from "./types";

/**
 * Who may hand a magic sign-in link to whom, and by which delivery.
 *
 * The axis is where the link GOES, not who the target is. Emailing one reaches
 * an address on the target's own row, so the actor gains nothing they can use;
 * copying one returns the raw link and is a durable session as that person with
 * nothing afterwards to show it wasn't them.
 *
 * `/api/admin/users/bulk-magic-link` has always emailed every board member AND
 * superuser in a district with no role ceiling, on exactly that reasoning — so
 * a superuser who could not mail ONE peer a link, while "send to everyone"
 * mailed that same peer one, was an inconsistency rather than a boundary. That
 * is the case the first test pins.
 *
 * `"copy-no-link"` is the third delivery: the same copy request sent with
 * `includeLink: false`, which mints no token at all. There is no link to
 * redeem, so it ranks with `"email"` rather than with `"copy"`.
 */

const EVERY_ROLE: Role[] = [
  "PLATFORM_ADMIN",
  "SUPERUSER",
  "ADMIN",
  "STAFF",
  "BOARD_PRESIDENT",
  "BOARD_MEMBER",
  "READER",
  "PUBLIC",
];

describe("canSendMagicLink", () => {
  it("lets a superuser EMAIL a peer superuser — the point of the change", () => {
    expect(canSendMagicLink("SUPERUSER", "SUPERUSER", "email")).toBe(true);
  });

  it("does NOT let a superuser COPY a peer superuser's link", () => {
    // The escalation that matters: a copied link is a silent session as them.
    expect(canSendMagicLink("SUPERUSER", "SUPERUSER", "copy")).toBe(false);
  });

  it("lets a superuser COPY a peer superuser's message when there is no link", () => {
    // `includeLink: false` mints no token at all, so what gets copied is the
    // admin's own message plus the district's public login URL. Nothing
    // privileged crosses, so the copy ceiling does not apply.
    expect(canSendMagicLink("SUPERUSER", "SUPERUSER", "copy-no-link")).toBe(true);
  });

  it("ranks copy-no-link with email, not with copy, for every pair", () => {
    // Stated as a property so a future edit can't quietly hand it the link
    // path's power: if you may email someone, you may copy a linkless message
    // for them, and vice versa.
    for (const actor of EVERY_ROLE) {
      for (const target of EVERY_ROLE) {
        expect(canSendMagicLink(actor, target, "copy-no-link")).toBe(
          canSendMagicLink(actor, target, "email")
        );
      }
    }
  });

  it("refuses a PLATFORM_ADMIN target on the linkless copy too", () => {
    // The env-only exclusion holds for all three deliveries — the shadow row
    // is not a person to write to under any of them.
    expect(canSendMagicLink("SUPERUSER", "PLATFORM_ADMIN", "copy-no-link")).toBe(false);
  });

  it("refuses every actor below SUPERUSER on the linkless copy", () => {
    for (const actor of ["ADMIN", "STAFF", "BOARD_PRESIDENT", "BOARD_MEMBER", "READER", "PUBLIC"] as Role[]) {
      expect(canSendMagicLink(actor, "BOARD_MEMBER", "copy-no-link")).toBe(false);
    }
    expect(canSendMagicLink(null, "BOARD_MEMBER", "copy-no-link")).toBe(false);
  });

  it("lets a platform admin copy a linkless message for every target", () => {
    for (const target of EVERY_ROLE) {
      expect(canSendMagicLink("PLATFORM_ADMIN", target, "copy-no-link")).toBe(true);
    }
  });

  it("lets a superuser copy a link for anyone below them", () => {
    for (const target of ["ADMIN", "STAFF", "BOARD_PRESIDENT", "BOARD_MEMBER", "READER"] as Role[]) {
      expect(canSendMagicLink("SUPERUSER", target, "copy")).toBe(true);
      expect(canSendMagicLink("SUPERUSER", target, "email")).toBe(true);
    }
  });

  it("lets a platform admin do both, for every target", () => {
    for (const target of EVERY_ROLE) {
      expect(canSendMagicLink("PLATFORM_ADMIN", target, "email")).toBe(true);
      expect(canSendMagicLink("PLATFORM_ADMIN", target, "copy")).toBe(true);
    }
  });

  it("refuses a PLATFORM_ADMIN target to a superuser, both deliveries", () => {
    // Env-only, so such a row should not exist. Refused rather than reasoned
    // about, for both deliveries — an email to it is an email to a sentinel.
    expect(canSendMagicLink("SUPERUSER", "PLATFORM_ADMIN", "email")).toBe(false);
    expect(canSendMagicLink("SUPERUSER", "PLATFORM_ADMIN", "copy")).toBe(false);
  });

  it("refuses every actor below SUPERUSER outright", () => {
    // The route requires SUPERUSER anyway; this keeps the helper safe to reuse
    // somewhere that does not.
    for (const actor of ["ADMIN", "STAFF", "BOARD_PRESIDENT", "BOARD_MEMBER", "READER", "PUBLIC"] as Role[]) {
      expect(canSendMagicLink(actor, "BOARD_MEMBER", "email")).toBe(false);
      expect(canSendMagicLink(actor, "BOARD_MEMBER", "copy")).toBe(false);
    }
  });

  it("refuses a missing actor role, and treats a missing target as below", () => {
    expect(canSendMagicLink(null, "BOARD_MEMBER", "email")).toBe(false);
    expect(canSendMagicLink(undefined, "BOARD_MEMBER", "copy")).toBe(false);
    // An unknown target is not a superuser, so it does not get the copy ceiling.
    expect(canSendMagicLink("SUPERUSER", null, "copy")).toBe(true);
  });

  it("never lets copy exceed email for the same pair", () => {
    // Stated as a property: email is the weaker delivery, so anything copyable
    // must be emailable. A future edit that inverts this would be a hole.
    for (const actor of EVERY_ROLE) {
      for (const target of EVERY_ROLE) {
        if (canSendMagicLink(actor, target, "copy")) {
          expect(canSendMagicLink(actor, target, "email")).toBe(true);
        }
      }
    }
  });
});
