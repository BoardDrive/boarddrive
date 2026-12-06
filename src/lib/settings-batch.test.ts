import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * These pin down the property the batched readers were added for: N keys cost
 * ONE query, not N. The whole point of `getPlatformSettings` /
 * `getTenantSettings` is round trips — the NextAuth config factory reads four
 * platform keys on every `auth()` call, and the root layout reads six tenant
 * keys above every Suspense boundary in the app — so a regression that quietly
 * restores per-key queries is a latency regression with no visible symptom.
 *
 * Everything else asserted here is the behaviour the single-key readers always
 * had and must keep: env fallback, blank-row-means-unset, and the 60s cache.
 *
 * The databases are mocked. What's under test is the caching and batching
 * logic, not Postgres's ability to satisfy `key IN (...)`.
 */

interface Row { key: string; value: string | null }

let platformRows: Row[] = [];
let tenantRows: Row[] = [];

const platformQuery = vi.fn<(...args: unknown[]) => void>();
const tenantQuery = vi.fn<(...args: unknown[]) => void>();

function selectChain(rows: () => Row[], spy: (...args: unknown[]) => void) {
  return () => ({
    from: () => ({
      where: async (...args: unknown[]) => {
        spy(...args);
        return rows();
      },
    }),
  });
}

vi.mock("./db/control", () => ({
  getControlDb: () => ({ select: selectChain(() => platformRows, platformQuery) }),
}));
vi.mock("./db/tenant-db", () => ({
  getTenantDb: async () => ({ select: selectChain(() => tenantRows, tenantQuery) }),
}));

const {
  getPlatformSetting,
  getPlatformSettings,
  getTenantSetting,
  getTenantSettings,
  getTenantSettingFresh,
  clearSettingsCache,
  platformEnvSources,
} = await import("./settings");

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  clearSettingsCache();
  platformRows = [];
  tenantRows = [];
  delete process.env.RESEND_API_KEY;
  delete process.env.EMAIL_FROM;
});

describe("getPlatformSettings", () => {
  it("reads every requested key in one query", async () => {
    platformRows = [
      { key: "googleClientId", value: "cid" },
      { key: "googleClientSecret", value: "secret" },
    ];
    const out = await getPlatformSettings([
      "googleClientId",
      "googleClientSecret",
      "resendApiKey",
      "emailFrom",
    ]);
    expect(platformQuery).toHaveBeenCalledTimes(1);
    expect(out).toEqual({
      googleClientId: "cid",
      googleClientSecret: "secret",
      resendApiKey: null,
      emailFrom: null,
    });
  });

  it("serves a second batch entirely from cache — zero further queries", async () => {
    platformRows = [{ key: "aiModel", value: "m" }];
    await getPlatformSettings(["aiModel", "aiApiKey"]);
    expect(platformQuery).toHaveBeenCalledTimes(1);

    await getPlatformSettings(["aiModel", "aiApiKey"]);
    expect(await getPlatformSetting("aiApiKey")).toBeNull();
    expect(platformQuery).toHaveBeenCalledTimes(1);
  });

  it("queries only the keys the cache is missing", async () => {
    platformRows = [{ key: "aiModel", value: "m" }];
    await getPlatformSettings(["aiModel"]);
    platformRows = [{ key: "aiProvider", value: "anthropic" }];
    const out = await getPlatformSettings(["aiModel", "aiProvider"]);
    expect(platformQuery).toHaveBeenCalledTimes(2);
    expect(out).toEqual({ aiModel: "m", aiProvider: "anthropic" });
  });

  it("falls back to the env var when the row is absent or blank", async () => {
    process.env.RESEND_API_KEY = "re_from_env";
    platformRows = [{ key: "emailFrom", value: "" }];
    process.env.EMAIL_FROM = "board@example.org";
    const out = await getPlatformSettings(["resendApiKey", "emailFrom"]);
    expect(out).toEqual({ resendApiKey: "re_from_env", emailFrom: "board@example.org" });
  });

  it("caches a miss so an unset key doesn't re-query every call", async () => {
    await getPlatformSetting("neonApiKey");
    await getPlatformSetting("neonApiKey");
    expect(platformQuery).toHaveBeenCalledTimes(1);
  });

  it("tolerates a duplicated key in the request list", async () => {
    platformRows = [{ key: "aiModel", value: "m" }];
    const out = await getPlatformSettings(["aiModel", "aiModel"]);
    expect(platformQuery).toHaveBeenCalledTimes(1);
    expect(out).toEqual({ aiModel: "m" });
  });

  it("re-reads after clearSettingsCache()", async () => {
    platformRows = [{ key: "aiModel", value: "old" }];
    expect(await getPlatformSetting("aiModel")).toBe("old");
    platformRows = [{ key: "aiModel", value: "new" }];
    expect(await getPlatformSetting("aiModel")).toBe("old");
    clearSettingsCache();
    expect(await getPlatformSetting("aiModel")).toBe("new");
  });

  it("expires the cache after the TTL", async () => {
    vi.useFakeTimers();
    platformRows = [{ key: "aiModel", value: "old" }];
    expect(await getPlatformSetting("aiModel")).toBe("old");
    platformRows = [{ key: "aiModel", value: "new" }];
    vi.advanceTimersByTime(61_000);
    expect(await getPlatformSetting("aiModel")).toBe("new");
  });
});

describe("getTenantSettings", () => {
  it("reads the layout's whole key set in one query", async () => {
    tenantRows = [
      { key: "districtName", value: "Wheeling THS" },
      { key: "brandDark", value: "#123456" },
    ];
    const out = await getTenantSettings(
      ["districtName", "brandDark", "brandAccent", "brandLogo", "libraryEnabled", "aiEnabled"],
      "tenant-1"
    );
    expect(tenantQuery).toHaveBeenCalledTimes(1);
    expect(out.districtName).toBe("Wheeling THS");
    expect(out.brandDark).toBe("#123456");
    expect(out.brandLogo).toBeNull();
  });

  it("lets single-key reads land on the batch's cache", async () => {
    tenantRows = [{ key: "brandAccent", value: "#FFB92A" }];
    await getTenantSettings(["brandAccent", "brandLogo"], "tenant-1");
    expect(tenantQuery).toHaveBeenCalledTimes(1);

    expect(await getTenantSetting("brandAccent", "tenant-1")).toBe("#FFB92A");
    expect(await getTenantSetting("brandLogo", "tenant-1")).toBeNull();
    expect(tenantQuery).toHaveBeenCalledTimes(1);
  });

  it("shares one query between concurrent misses on the same keys", async () => {
    tenantRows = [{ key: "reviewPreviewAudience", value: "board" }];
    const [a, b] = await Promise.all([
      getTenantSettings(["reviewPreviewAudience"], "tenant-1"),
      getTenantSettings(["reviewPreviewAudience"], "tenant-1"),
    ]);
    expect(a.reviewPreviewAudience).toBe("board");
    expect(b.reviewPreviewAudience).toBe("board");
    expect(tenantQuery).toHaveBeenCalledTimes(1);
  });

  it("does not share a query across districts", async () => {
    tenantRows = [{ key: "districtName", value: "Same" }];
    await Promise.all([
      getTenantSettings(["districtName"], "tenant-a"),
      getTenantSettings(["districtName"], "tenant-b"),
    ]);
    expect(tenantQuery).toHaveBeenCalledTimes(2);
  });

  it("keys the cache per tenant — one district's value never answers another's", async () => {
    tenantRows = [{ key: "districtName", value: "District A" }];
    expect(await getTenantSetting("districtName", "tenant-a")).toBe("District A");

    tenantRows = [{ key: "districtName", value: "District B" }];
    expect(await getTenantSetting("districtName", "tenant-b")).toBe("District B");
    expect(await getTenantSetting("districtName", "tenant-a")).toBe("District A");
    expect(tenantQuery).toHaveBeenCalledTimes(2);
  });
});

/**
 * The read-after-write hole the cache opens, and the one reader that closes it.
 *
 * A miss is cached like any other value, and `clearSettingsCache()` only
 * reaches the instance that runs it. Across two serverless instances that
 * means a save on one and a stale nothing on the other for up to the TTL —
 * which is how the Drive setup run reported "Drive root folder ID is not
 * configured" for a folder it had just saved two steps earlier.
 */
describe("getTenantSettingFresh", () => {
  it("ignores a cached miss and returns what is in the row now", async () => {
    tenantRows = [];
    expect(await getTenantSetting("driveRootFolderId", "t1")).toBeNull();

    // The save lands — on another instance, so this cache is never cleared.
    tenantRows = [{ key: "driveRootFolderId", value: "folder-123" }];

    expect(await getTenantSetting("driveRootFolderId", "t1")).toBeNull();
    expect(await getTenantSettingFresh("driveRootFolderId", "t1")).toBe("folder-123");
  });

  it("corrects the cache, so the next cached read agrees", async () => {
    tenantRows = [];
    await getTenantSetting("driveRootFolderId", "t1");
    tenantRows = [{ key: "driveRootFolderId", value: "folder-123" }];

    await getTenantSettingFresh("driveRootFolderId", "t1");

    tenantQuery.mockClear();
    expect(await getTenantSetting("driveRootFolderId", "t1")).toBe("folder-123");
    expect(tenantQuery).not.toHaveBeenCalled();
  });

  it("treats a blank row as unset, exactly as the cached reader does", async () => {
    tenantRows = [{ key: "driveRootFolderId", value: "" }];
    expect(await getTenantSettingFresh("driveRootFolderId", "t1")).toBeNull();
  });
});

/**
 * The platform settings pages read the table, so a setting configured only by
 * environment variable showed as blank or off while the server used it (the
 * review tool and the voice settings did). `platformEnvSources` is what lets
 * the page say where the value in use comes from.
 */
describe("platformEnvSources", () => {
  beforeEach(() => {
    delete process.env.REVIEW_TOOL_ENABLED;
    delete process.env.TWILIO_AUTH_TOKEN;
  });

  it("names the variable and value for each setting the environment supplies", () => {
    process.env.REVIEW_TOOL_ENABLED = "true";
    process.env.TWILIO_AUTH_TOKEN = "tok";
    const out = platformEnvSources(new Set());
    expect(out.reviewToolEnabled).toEqual({ envVar: "REVIEW_TOOL_ENABLED", value: "true" });
    expect(out.twilioAuthToken).toEqual({ envVar: "TWILIO_AUTH_TOKEN", value: "tok" });
  });

  it("leaves out a setting with a saved value, which wins over the environment", () => {
    process.env.REVIEW_TOOL_ENABLED = "true";
    expect(platformEnvSources(new Set(["reviewToolEnabled"]))).not.toHaveProperty("reviewToolEnabled");
  });

  it("ignores an empty environment variable", () => {
    process.env.REVIEW_TOOL_ENABLED = "";
    expect(platformEnvSources(new Set())).not.toHaveProperty("reviewToolEnabled");
  });
});
