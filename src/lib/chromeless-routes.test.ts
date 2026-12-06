import { describe, it, expect } from "vitest";
import { isChromelessRoute, isPublicArchiveRoute } from "@/lib/chromeless-routes";

describe("isChromelessRoute", () => {
  it("covers signup and anything under it", () => {
    expect(isChromelessRoute("/signup")).toBe(true);
    expect(isChromelessRoute("/signup/")).toBe(true);
  });
  it("leaves ordinary district routes alone", () => {
    for (const p of ["/dashboard", "/archive", "/platform/tenants", "/meetings/abc", "/login"]) {
      expect(isChromelessRoute(p), p).toBe(false);
    }
  });
  it("leaves the no-login demo with chrome (sidebar is inert, not hidden)", () => {
    expect(isChromelessRoute("/demo")).toBe(false);
    expect(isChromelessRoute("/demo/meetings/demo-meeting-regular/edit")).toBe(false);
  });
  it("does not catch a district whose path merely starts with the letters", () => {
    expect(isChromelessRoute("/signups-district/dashboard")).toBe(false);
    expect(isChromelessRoute("/demonstration-district/dashboard")).toBe(false);
  });
});

describe("isPublicArchiveRoute", () => {
  it("hides chrome only for a PUBLIC visitor on /archive", () => {
    expect(isPublicArchiveRoute("/archive", "PUBLIC")).toBe(true);
  });
  it("normalizes off the tenant slug usePathname() still carries", () => {
    expect(isPublicArchiveRoute("/riverbend/archive", "PUBLIC")).toBe(true);
  });
  it("leaves every other role's /archive chrome alone", () => {
    for (const role of ["READER", "STAFF", "ADMIN", "SUPERUSER", "BOARD_MEMBER", "BOARD_PRESIDENT", "PLATFORM_ADMIN"]) {
      expect(isPublicArchiveRoute("/archive", role), role).toBe(false);
    }
  });
  it("leaves every other route alone even for PUBLIC", () => {
    for (const p of ["/dashboard", "/meetings/abc", "/login", "/"]) {
      expect(isPublicArchiveRoute(p, "PUBLIC"), p).toBe(false);
    }
  });
});
