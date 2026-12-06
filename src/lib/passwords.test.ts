import { describe, expect, it } from "vitest";
import { newPasswordProblem, sessionPredatesPasswordChange } from "./passwords";
import { canSetUserPassword } from "./permissions";

describe("newPasswordProblem", () => {
  it("accepts 12 or more characters", () => {
    expect(newPasswordProblem("correct horse")).toBeNull();
  });
  it("refuses short, empty, non-string and blank passwords", () => {
    expect(newPasswordProblem("short")).toMatch(/12/);
    expect(newPasswordProblem("")).toBeTruthy();
    expect(newPasswordProblem(undefined)).toBeTruthy();
    expect(newPasswordProblem(" ".repeat(20))).toBeTruthy();
  });
  it("refuses anything bcrypt would truncate", () => {
    expect(newPasswordProblem("a".repeat(72))).toBeNull();
    expect(newPasswordProblem("a".repeat(73))).toMatch(/72/);
    // 36 two-byte characters is 72 bytes; one more is over.
    expect(newPasswordProblem("é".repeat(36))).toBeNull();
    expect(newPasswordProblem("é".repeat(37))).toBeTruthy();
  });
});

describe("sessionPredatesPasswordChange", () => {
  it("never refuses when the password was never changed", () => {
    expect(sessionPredatesPasswordChange(undefined, null)).toBe(false);
  });
  it("refuses sessions that began before the change", () => {
    expect(sessionPredatesPasswordChange(1000, new Date(2000))).toBe(true);
    expect(sessionPredatesPasswordChange(undefined, 1)).toBe(true);
  });
  it("keeps sessions that began after it", () => {
    expect(sessionPredatesPasswordChange(3000, new Date(2000))).toBe(false);
  });
});

describe("canSetUserPassword", () => {
  it("lets a superuser set passwords below superuser only", () => {
    for (const r of ["ADMIN", "STAFF", "BOARD_PRESIDENT", "BOARD_MEMBER", "READER", "PUBLIC"] as const) {
      expect(canSetUserPassword("SUPERUSER", r)).toBe(true);
    }
    expect(canSetUserPassword("SUPERUSER", "SUPERUSER")).toBe(false);
  });
  it("lets a platform admin set anyone's, but never a PLATFORM_ADMIN row", () => {
    expect(canSetUserPassword("PLATFORM_ADMIN", "SUPERUSER")).toBe(true);
    expect(canSetUserPassword("PLATFORM_ADMIN", "PLATFORM_ADMIN")).toBe(false);
  });
  it("refuses everyone else", () => {
    expect(canSetUserPassword("ADMIN", "STAFF")).toBe(false);
    expect(canSetUserPassword(null, "STAFF")).toBe(false);
  });
});
