import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Attaching file storage to a district that was created without it — the
 * normal first-install order on a single-project self-host.
 */

let tenantRow: { neonProjectId: string | null } | undefined;
vi.mock("@/lib/db/control", () => ({
  getControlDb: () => ({ query: { tenants: { findFirst: async () => tenantRow } } }),
}));
vi.mock("@/lib/db/control-schema", () => ({ tenants: { id: "id" } }));

const findProjectByEndpoint = vi.fn(async (_endpointId: string, _key?: string): Promise<string | null> => null);
vi.mock("@/lib/neon/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/neon/api")>();
  return {
    getDefaultBranchId: async () => "br-main",
    findProjectByEndpoint,
    neonEndpointIdFromUrl: actual.neonEndpointIdFromUrl,
    neonApiConfigured: () => Boolean(process.env.NEON_API_KEY),
    neonApiKeyAvailable: async () => Boolean(process.env.NEON_API_KEY || platformSettings.neonApiKey),
  };
});

const provisionTenantStorage = vi.fn();
const localStorageConfigFromEnv = vi.fn(() => null as unknown);
let integrationEnv: unknown = null;
const provisionStorageFromIntegrationEnv = vi.fn(async () => null as unknown);
vi.mock("@/lib/neon/storage", () => ({
  provisionTenantStorage,
  localStorageConfigFromEnv,
  integrationStorageEnv: () => integrationEnv,
  provisionStorageFromIntegrationEnv,
}));

const platformSettings: Record<string, string | null> = {};
const setPlatformSetting = vi.fn(async (k: string, v: string) => { platformSettings[k] = v; });
vi.mock("@/lib/settings", () => ({
  getPlatformSetting: async (k: string) => platformSettings[k] ?? null,
  setPlatformSetting,
  clearSettingsCache: () => {},
}));

let has = false;
const setHostedStorage = vi.fn();
vi.mock("./tenant-storage-config", () => ({
  hasHostedStorage: async () => has,
  setHostedStorage,
}));
const evictTenantStore = vi.fn();
vi.mock("./tenant-store", () => ({ evictTenantStore }));

const { attachHostedStorage, autoAttachIntegrationStorage, hostedStorageStatus, resetAutoAttachState } =
  await import("./attach-hosted-storage");

const CONFIG = { endpoint: "https://s3", region: "r", bucket: "files", accessKeyId: "a", secretAccessKey: "s" };

beforeEach(() => {
  tenantRow = { neonProjectId: null };
  has = false;
  integrationEnv = null;
  vi.clearAllMocks();
  resetAutoAttachState();
  for (const k of Object.keys(platformSettings)) delete platformSettings[k];
  delete process.env.NEON_API_KEY;
  // Explicit, so these tests read the same in the self-hosted release.
  process.env.NEON_SINGLE_PROJECT = "false";
});
afterEach(() => {
  delete process.env.NEON_API_KEY;
  delete process.env.NEON_SINGLE_PROJECT;
});

describe("hostedStorageStatus", () => {
  it("is null for an unknown district", async () => {
    tenantRow = undefined;
    expect(await hostedStorageStatus("t1")).toBeNull();
  });

  it("says why a single-project install cannot provision yet", async () => {
    process.env.NEON_SINGLE_PROJECT = "true";
    const status = await hostedStorageStatus("t1");
    expect(status).toMatchObject({ hasStorage: false, canProvision: false, needsKey: true });
    expect(status && !status.hasStorage && status.reason).toMatch(/Neon API key/);
  });

  it("can provision once the key and project id are set", async () => {
    process.env.NEON_SINGLE_PROJECT = "true";
    process.env.NEON_API_KEY = "k";
    platformSettings.neonProjectId = "proj-1";
    expect(await hostedStorageStatus("t1")).toEqual({ hasStorage: false, canProvision: true, reason: null });
  });
});

describe("attachHostedStorage", () => {
  it("refuses a district that already has storage", async () => {
    has = true;
    expect(await attachHostedStorage("t1")).toMatchObject({ ok: false, status: 409 });
    expect(provisionTenantStorage).not.toHaveBeenCalled();
  });

  it("provisions the single project's bucket and records it", async () => {
    process.env.NEON_SINGLE_PROJECT = "true";
    process.env.NEON_API_KEY = "k";
    platformSettings.neonProjectId = "proj-1";
    provisionTenantStorage.mockResolvedValueOnce(CONFIG);
    expect(await attachHostedStorage("t1")).toEqual({ ok: true });
    expect(provisionTenantStorage).toHaveBeenCalledWith("proj-1", "br-main");
    expect(setHostedStorage).toHaveBeenCalledWith("t1", CONFIG);
    expect(evictTenantStore).toHaveBeenCalledWith("t1");
  });

  it("uses the district's own project when it has one", async () => {
    process.env.NEON_API_KEY = "k";
    tenantRow = { neonProjectId: "proj-district" };
    provisionTenantStorage.mockResolvedValueOnce(CONFIG);
    expect(await attachHostedStorage("t1")).toEqual({ ok: true });
    expect(provisionTenantStorage).toHaveBeenCalledWith("proj-district", "br-main");
  });

  it("explains a region without object storage and records nothing", async () => {
    process.env.NEON_SINGLE_PROJECT = "true";
    process.env.NEON_API_KEY = "k";
    platformSettings.neonProjectId = "proj-1";
    provisionTenantStorage.mockResolvedValueOnce(null);
    const result = await attachHostedStorage("t1");
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(setHostedStorage).not.toHaveBeenCalled();
  });

  it("checks a pasted key against this install's project, saves both, then provisions", async () => {
    process.env.NEON_SINGLE_PROJECT = "true";
    const before = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "postgresql://u:p@ep-cool-sky-a1b2c3d4-pooler.c-7.us-east-1.aws.neon.tech/neondb";
    findProjectByEndpoint.mockResolvedValueOnce("proj-9");
    provisionTenantStorage.mockResolvedValueOnce(CONFIG);
    const key = "napi_" + "x".repeat(40);
    expect(await attachHostedStorage("t1", { neonApiKey: ` ${key} ` })).toEqual({ ok: true });
    expect(findProjectByEndpoint).toHaveBeenCalledWith("ep-cool-sky-a1b2c3d4", key);
    expect(setPlatformSetting).toHaveBeenCalledWith("neonApiKey", key);
    expect(setPlatformSetting).toHaveBeenCalledWith("neonProjectId", "proj-9");
    expect(provisionTenantStorage).toHaveBeenCalledWith("proj-9", "br-main");
    process.env.DATABASE_URL = before;
  });

  it("saves nothing when the pasted key can't see this install's project", async () => {
    process.env.NEON_SINGLE_PROJECT = "true";
    const before = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "postgresql://u:p@ep-cool-sky-a1b2c3d4.c-7.us-east-1.aws.neon.tech/neondb";
    const result = await attachHostedStorage("t1", { neonApiKey: "napi_" + "y".repeat(40) });
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(setPlatformSetting).not.toHaveBeenCalled();
    expect(provisionTenantStorage).not.toHaveBeenCalled();
    process.env.DATABASE_URL = before;
  });

  it("refuses a pasted key outside single-project mode", async () => {
    const result = await attachHostedStorage("t1", { neonApiKey: "napi_" + "z".repeat(40) });
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(findProjectByEndpoint).not.toHaveBeenCalled();
    expect(setPlatformSetting).not.toHaveBeenCalled();
  });

  it("uses the Neon integration's credential with no API key", async () => {
    process.env.NEON_SINGLE_PROJECT = "true";
    integrationEnv = { endpoint: "e" };
    expect(await hostedStorageStatus("t1")).toEqual({ hasStorage: false, canProvision: true, reason: null });
    provisionStorageFromIntegrationEnv.mockResolvedValueOnce(CONFIG);
    expect(await attachHostedStorage("t1")).toEqual({ ok: true });
    expect(setHostedStorage).toHaveBeenCalledWith("t1", CONFIG);
    expect(provisionTenantStorage).not.toHaveBeenCalled();
  });

  it("falls back to the env-configured store for a local district", async () => {
    localStorageConfigFromEnv.mockReturnValueOnce(CONFIG);
    expect(await attachHostedStorage("t1")).toEqual({ ok: true });
    expect(provisionTenantStorage).not.toHaveBeenCalled();
    expect(setHostedStorage).toHaveBeenCalledWith("t1", CONFIG);
  });
});

describe("autoAttachIntegrationStorage", () => {
  it("sets up the integration's storage with no click on a district's own copy", async () => {
    process.env.NEON_SINGLE_PROJECT = "true";
    integrationEnv = { endpoint: "e" };
    provisionStorageFromIntegrationEnv.mockResolvedValueOnce(CONFIG);
    expect(await autoAttachIntegrationStorage("t1")).toBe(true);
    expect(setHostedStorage).toHaveBeenCalledWith("t1", CONFIG);
  });

  it("does nothing on the hosted service or without the credential", async () => {
    integrationEnv = { endpoint: "e" };
    expect(await autoAttachIntegrationStorage("t1")).toBe(false);
    process.env.NEON_SINGLE_PROJECT = "true";
    integrationEnv = null;
    expect(await autoAttachIntegrationStorage("t1")).toBe(false);
    expect(provisionStorageFromIntegrationEnv).not.toHaveBeenCalled();
  });

  it("runs once for concurrent callers and backs off after a failure", async () => {
    process.env.NEON_SINGLE_PROJECT = "true";
    integrationEnv = { endpoint: "e" };
    provisionStorageFromIntegrationEnv.mockResolvedValue(null);
    const [a, b] = await Promise.all([
      autoAttachIntegrationStorage("t1", 0),
      autoAttachIntegrationStorage("t1", 0),
    ]);
    expect([a, b]).toEqual([false, false]);
    expect(provisionStorageFromIntegrationEnv).toHaveBeenCalledTimes(1);
    expect(await autoAttachIntegrationStorage("t1", 60_000)).toBe(false);
    expect(provisionStorageFromIntegrationEnv).toHaveBeenCalledTimes(1);
    await autoAttachIntegrationStorage("t1", 11 * 60_000);
    expect(provisionStorageFromIntegrationEnv).toHaveBeenCalledTimes(2);
    provisionStorageFromIntegrationEnv.mockReset();
  });
});
