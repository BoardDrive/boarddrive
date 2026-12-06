import { describe, it, expect, afterEach, vi } from "vitest";
import { tenantRegionId } from "./api";

/**
 * Where a new district's database gets created.
 *
 * Worth testing because both failure directions are quiet. Returning the wrong
 * region puts a tenant a cross-region hop away from the control DB for the life
 * of the project — Neon cannot move it afterwards. Returning undefined when a
 * region WAS derivable silently reintroduces the coin flip this replaced.
 */

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("tenantRegionId", () => {
  it("uses NEON_REGION when set, whatever the control DB says", () => {
    vi.stubEnv("NEON_REGION", "aws-eu-central-1");
    vi.stubEnv("DATABASE_URL", "postgres://u:p@ep-a.c-7.us-east-1.aws.neon.tech/db");
    expect(tenantRegionId()).toBe("aws-eu-central-1");
  });

  it("follows the control DB's region so the two are colocated", () => {
    vi.stubEnv("NEON_REGION", "");
    vi.stubEnv("DATABASE_URL", "postgres://u:p@ep-cool-sky-a1b2c3d4.c-7.us-east-1.aws.neon.tech/db");
    expect(tenantRegionId()).toBe("aws-us-east-1");
  });

  it("reads through a -pooler host", () => {
    vi.stubEnv("NEON_REGION", "");
    vi.stubEnv("DATABASE_URL", "postgres://u:p@ep-calm-lake-e5f6g7h8-pooler.c-4.us-east-2.aws.neon.tech/db");
    expect(tenantRegionId()).toBe("aws-us-east-2");
  });

  // Neon writes Azure regions as a single label (eastus2), not AWS's
  // three-part us-east-1. A pattern tight enough for one rejects the other,
  // so the parse keys off position instead.
  it("handles Azure's single-label region names", () => {
    vi.stubEnv("NEON_REGION", "");
    vi.stubEnv("DATABASE_URL", "postgres://u:p@ep-a.c-2.eastus2.azure.neon.tech/db");
    expect(tenantRegionId()).toBe("azure-eastus2");
  });

  it("ignores a non-Neon host even when it has a provider-shaped label", () => {
    vi.stubEnv("NEON_REGION", "");
    vi.stubEnv("DATABASE_URL", "postgres://u:p@db.us-east-1.aws.example.com/board");
    expect(tenantRegionId()).toBeUndefined();
  });

  it("returns undefined for a non-Neon control DB rather than guessing", () => {
    vi.stubEnv("NEON_REGION", "");
    vi.stubEnv("DATABASE_URL", "postgres://u:p@localhost:5432/board");
    expect(tenantRegionId()).toBeUndefined();
  });

  it("returns undefined when DATABASE_URL is absent or unparseable", () => {
    vi.stubEnv("NEON_REGION", "");
    vi.stubEnv("DATABASE_URL", "");
    expect(tenantRegionId()).toBeUndefined();

    vi.stubEnv("DATABASE_URL", "not a url");
    expect(tenantRegionId()).toBeUndefined();
  });

  it("does not mistake a host with no provider label for a region", () => {
    vi.stubEnv("NEON_REGION", "");
    vi.stubEnv("DATABASE_URL", "postgres://u:p@db.internal.example.com/board");
    expect(tenantRegionId()).toBeUndefined();
  });
});
