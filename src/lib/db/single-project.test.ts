import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SELF_HOSTED_RELEASE } from "@/lib/distribution";

/**
 * Single-Neon-project mode (src/lib/db/single-project.ts). The rules that keep
 * it safe: it never creates a Neon project even when an API key is set, the
 * district row never names a project (deleting a district deletes a named
 * project — here that would take the control database with it), and the
 * sibling database is created over the DIRECT connection.
 */

const createNeonProject = vi.fn();
const getDefaultBranchId = vi.fn(async () => "br-main");
const findProjectByEndpoint = vi.fn(async (_endpointId: string): Promise<string | null> => null);
vi.mock("@/lib/neon/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/neon/api")>();
  return {
    createNeonProject,
    getDefaultBranchId,
    findProjectByEndpoint,
    neonEndpointIdFromUrl: actual.neonEndpointIdFromUrl,
    neonApiConfigured: () => Boolean(process.env.NEON_API_KEY),
    neonApiKeyAvailable: async () => Boolean(process.env.NEON_API_KEY),
  };
});

const provisionTenantStorage = vi.fn();
const localStorageConfigFromEnv = vi.fn(() => null);
const provisionStorageFromIntegrationEnv = vi.fn(async () => null as unknown);
vi.mock("@/lib/neon/storage", () => ({
  provisionTenantStorage,
  localStorageConfigFromEnv,
  provisionStorageFromIntegrationEnv,
}));

const platformSettings: Record<string, string | null> = {};
const setPlatformSetting = vi.fn(async (k: string, v: string) => { platformSettings[k] = v; });
vi.mock("@/lib/settings", () => ({
  getPlatformSetting: async (k: string) => platformSettings[k] ?? null,
  setPlatformSetting,
}));

const queries: { url: string; sql: string }[] = [];
vi.mock("./control", () => ({
  createDriverPool: (url: string) => ({
    query: async (sql: string) => {
      queries.push({ url, sql });
    },
    end: async () => {},
  }),
  createDrizzle: vi.fn(),
}));

const { unpooledControlUrl, singleNeonProjectMode } = await import("./single-project");
const { provisionTenantDatabase, provisionHostedStorage } = await import("./provision-tenant");

const POOLED = "postgresql://neondb_owner:pw@ep-cool-fog-a1b2c3-pooler.c-2.us-east-1.aws.neon.tech/neondb?sslmode=require";
const DIRECT = "postgresql://neondb_owner:pw@ep-cool-fog-a1b2c3.c-2.us-east-1.aws.neon.tech/neondb?sslmode=require";

const saved = { ...process.env };
beforeEach(() => {
  queries.length = 0;
  createNeonProject.mockReset();
  provisionTenantStorage.mockReset();
  for (const k of Object.keys(platformSettings)) delete platformSettings[k];
  process.env.NEON_SINGLE_PROJECT = "true";
  process.env.DATABASE_URL = POOLED;
  delete process.env.DATABASE_URL_UNPOOLED;
  delete process.env.POSTGRES_URL_NON_POOLING;
  delete process.env.NEON_API_KEY;
});
afterEach(() => {
  process.env = { ...saved };
});

describe("unpooledControlUrl", () => {
  it("prefers the integration's unpooled URL", () => {
    expect(unpooledControlUrl({ DATABASE_URL: POOLED, DATABASE_URL_UNPOOLED: DIRECT })).toBe(DIRECT);
  });
  it("strips -pooler from Neon's pooled host otherwise", () => {
    expect(unpooledControlUrl({ DATABASE_URL: POOLED })).toBe(DIRECT);
  });
  it("leaves a direct URL alone", () => {
    expect(unpooledControlUrl({ DATABASE_URL: DIRECT })).toBe(DIRECT);
  });
});

describe("provisionTenantDatabase in single-project mode", () => {
  it("follows the flag, and the build when it is unset", () => {
    expect(singleNeonProjectMode({ NEON_SINGLE_PROJECT: "true" })).toBe(true);
    expect(singleNeonProjectMode({ NEON_SINGLE_PROJECT: "false" })).toBe(false);
    expect(singleNeonProjectMode({ NEON_SINGLE_PROJECT: " TRUE " })).toBe(true);
    expect(singleNeonProjectMode({})).toBe(SELF_HOSTED_RELEASE);
  });

  it("creates a sibling database over the direct connection and records no project", async () => {
    const result = await provisionTenantDatabase("lhs");
    expect(queries).toEqual([{ url: DIRECT, sql: 'CREATE DATABASE "bd_tenant_lhs"' }]);
    expect(result.neonProjectId).toBeNull();
    expect(result.neonBranchId).toBeNull();
    expect(new URL(result.directUri).pathname).toBe("/bd_tenant_lhs");
    expect(new URL(result.directUri).hostname).toBe(new URL(DIRECT).hostname);
  });

  it("never creates a Neon project, even with an API key set", async () => {
    process.env.NEON_API_KEY = "napi_test";
    await provisionTenantDatabase("lhs");
    expect(createNeonProject).not.toHaveBeenCalled();
  });
});

describe("provisionHostedStorage in single-project mode", () => {
  const provisioned = { neonProjectId: null, neonBranchId: null, directUri: DIRECT };

  it("uses the project's bucket when an API key and project id are set", async () => {
    process.env.NEON_API_KEY = "napi_test";
    platformSettings.neonProjectId = "proj-123";
    provisionTenantStorage.mockResolvedValue({ bucket: "files" });
    await expect(provisionHostedStorage(provisioned)).resolves.toEqual({ bucket: "files" });
    expect(provisionTenantStorage).toHaveBeenCalledWith("proj-123", "br-main");
  });

  it("uses the Neon integration's storage credential first, with no API key", async () => {
    provisionStorageFromIntegrationEnv.mockResolvedValueOnce({ bucket: "files" });
    await expect(provisionHostedStorage(provisioned)).resolves.toEqual({ bucket: "files" });
    expect(provisionTenantStorage).not.toHaveBeenCalled();
  });

  it("finds the project from DATABASE_URL's endpoint and saves its id", async () => {
    process.env.NEON_API_KEY = "napi_test";
    const before = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "postgresql://u:p@ep-cool-sky-a1b2c3d4-pooler.c-7.us-east-1.aws.neon.tech/neondb";
    findProjectByEndpoint.mockResolvedValueOnce("proj-found");
    provisionTenantStorage.mockResolvedValue({ bucket: "files" });
    await expect(provisionHostedStorage(provisioned)).resolves.toEqual({ bucket: "files" });
    expect(findProjectByEndpoint).toHaveBeenCalledWith("ep-cool-sky-a1b2c3d4");
    expect(setPlatformSetting).toHaveBeenCalledWith("neonProjectId", "proj-found");
    expect(provisionTenantStorage).toHaveBeenCalledWith("proj-found", "br-main");
    process.env.DATABASE_URL = before;
  });

  it("falls back to env storage when the key can't find the project", async () => {
    process.env.NEON_API_KEY = "napi_test";
    await provisionHostedStorage(provisioned);
    expect(provisionTenantStorage).not.toHaveBeenCalled();
    expect(localStorageConfigFromEnv).toHaveBeenCalled();
  });

  it("creates the district without storage when Neon refuses it", async () => {
    process.env.NEON_API_KEY = "napi_test";
    platformSettings.neonProjectId = "proj-123";
    provisionTenantStorage.mockRejectedValue(new Error("object storage unavailable"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(provisionHostedStorage(provisioned)).resolves.toBeNull();
    spy.mockRestore();
  });
});

describe("defaultTenantSlug", () => {
  it("prefers DEFAULT_TENANT_SLUG, defaults to board in single-project mode, else none", async () => {
    const { defaultTenantSlug } = await import("./single-project");
    expect(defaultTenantSlug({ DEFAULT_TENANT_SLUG: " LHS " })).toBe("lhs");
    expect(defaultTenantSlug({ NEON_SINGLE_PROJECT: "true" })).toBe("board");
    expect(defaultTenantSlug({ NEON_SINGLE_PROJECT: "false" })).toBeNull();
    expect(defaultTenantSlug({})).toBe(SELF_HOSTED_RELEASE ? "board" : null);
  });
});
