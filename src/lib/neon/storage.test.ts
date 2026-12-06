import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";

/**
 * A new district's hosted storage.
 *
 * The property worth pinning down is the failure direction, which is the
 * opposite of backup-schedule.test.ts: a district with no storage cannot
 * accept uploads, so every failure is fatal EXCEPT `region_unavailable` — a
 * known, supported state where the district simply uses Google Drive. Getting
 * that split wrong either blocks provisioning in Oregon or registers a district
 * whose storage silently isn't there.
 */

const { s3 } = vi.hoisted(() => ({
  s3: {
    corsCalls: [] as unknown[],
    corsReply: (() => Promise.resolve({})) as () => Promise<unknown>,
  },
}));

vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class {
    send(cmd: { input: unknown }) {
      s3.corsCalls.push(cmd.input);
      return s3.corsReply();
    }
  },
  PutBucketCorsCommand: class {
    constructor(public input: unknown) {}
  },
}));

interface Call {
  url: string;
  method: string;
  body: unknown;
}

let calls: Call[];

function mockNeon(handler: (url: string, method: string) => { status?: number; json?: unknown }) {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const { status = 200, json = {} } = handler(url, method);
    return new Response(JSON.stringify(json), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  });
}

const STORAGE = {
  enabled: true,
  s3_endpoint: "https://br-test.storage.c-13.us-east-1.aws.neon.tech",
  region: "us-east-1",
  force_path_style: true,
};

function happyNeon(overrides: { buckets?: { name: string }[] } = {}) {
  return (url: string, method: string) => {
    if (url.endsWith("/storage")) return { json: STORAGE };
    if (url.endsWith("/buckets") && method === "GET") return { json: { buckets: overrides.buckets ?? [] } };
    if (url.endsWith("/buckets") && method === "POST") return { json: { bucket: { name: "files" } } };
    if (url.endsWith("/credentials") && method === "POST") {
      return { json: { token_id: "nak_live_abc", s3_secret_access_key: "nsk_live_secret" } };
    }
    return { json: {} };
  };
}

const noSleep = async () => {};

beforeEach(() => {
  calls = [];
  s3.corsCalls = [];
  s3.corsReply = () => Promise.resolve({});
  vi.stubEnv("NEON_API_KEY", "test-key");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("provisionTenantStorage", () => {
  it("creates the bucket, mints a credential, sets CORS, and returns Neon's own endpoint", async () => {
    const { provisionTenantStorage } = await import("./storage");
    mockNeon(happyNeon());

    const config = await provisionTenantStorage("proj-1", "br-test", { sleep: noSleep });

    expect(config).toEqual({
      endpoint: STORAGE.s3_endpoint,
      region: "us-east-1",
      bucket: "files",
      forcePathStyle: true,
      branchId: "br-test",
      accessKeyId: "nak_live_abc",
      secretAccessKey: "nsk_live_secret",
    });
    const bucketPost = calls.find((c) => c.url.endsWith("/buckets") && c.method === "POST");
    expect(bucketPost?.body).toEqual({ name: "files", access_level: "private" });
    const credPost = calls.find((c) => c.url.endsWith("/credentials"));
    expect(credPost?.body).toMatchObject({
      scopes: ["storage:read", "storage:write"],
      principal_type: "user",
    });
    expect(s3.corsCalls).toHaveLength(1);
  });

  it("reuses a bucket that already exists instead of recreating it", async () => {
    const { provisionTenantStorage } = await import("./storage");
    mockNeon(happyNeon({ buckets: [{ name: "files" }] }));
    await provisionTenantStorage("proj-1", "br-test", { sleep: noSleep });
    expect(calls.some((c) => c.url.endsWith("/buckets") && c.method === "POST")).toBe(false);
  });

  it("returns null — a Drive-only district — when the region has no object storage", async () => {
    const { provisionTenantStorage } = await import("./storage");
    mockNeon(() => ({ status: 404, json: { code: "STORAGE_NOT_ENABLED", reason: "region_unavailable" } }));
    await expect(provisionTenantStorage("proj-1", "br-test", { sleep: noSleep })).resolves.toBeNull();
    expect(calls.some((c) => c.url.endsWith("/buckets"))).toBe(false);
  });

  it("fails loudly for any other unavailable reason", async () => {
    const { provisionTenantStorage } = await import("./storage");
    mockNeon(() => ({ status: 404, json: { reason: "org_not_entitled" } }));
    await expect(provisionTenantStorage("proj-1", "br-test", { sleep: noSleep })).rejects.toThrow(
      /org_not_entitled/
    );
  });

  it("waits out a brand-new branch the storage service has not registered yet", async () => {
    const { provisionTenantStorage } = await import("./storage");
    let storageChecks = 0;
    const happy = happyNeon();
    mockNeon((url, method) => {
      if (url.endsWith("/storage") && ++storageChecks < 3) {
        return { status: 404, json: { reason: "branch_directory_missing" } };
      }
      return happy(url, method);
    });
    const config = await provisionTenantStorage("proj-1", "br-test", { sleep: noSleep });
    expect(storageChecks).toBe(3);
    expect(config?.endpoint).toBe(STORAGE.s3_endpoint);
  });

  it("gives up on an unregistered branch eventually rather than retrying forever", async () => {
    const { provisionTenantStorage } = await import("./storage");
    mockNeon(() => ({ status: 404, json: { reason: "branch_directory_missing" } }));
    await expect(provisionTenantStorage("proj-1", "br-test", { sleep: noSleep })).rejects.toThrow(
      /branch_directory_missing/
    );
  });

  it("revokes the credential it just minted when CORS cannot be set", async () => {
    const { provisionTenantStorage } = await import("./storage");
    mockNeon(happyNeon());
    s3.corsReply = async () => {
      throw new Error("cors refused");
    };
    await expect(provisionTenantStorage("proj-1", "br-test", { sleep: noSleep })).rejects.toThrow(
      "cors refused"
    );
    const revoke = calls.find((c) => c.method === "DELETE");
    expect(revoke?.url).toMatch(/\/credentials\/nak_live_abc$/);
  });
});

describe("localStorageConfigFromEnv", () => {
  it("is null unless every required variable is set", async () => {
    const { localStorageConfigFromEnv } = await import("./storage");
    vi.stubEnv("LOCAL_STORAGE_ENDPOINT", "http://localhost:9000");
    vi.stubEnv("LOCAL_STORAGE_BUCKET", "dev");
    vi.stubEnv("LOCAL_STORAGE_ACCESS_KEY_ID", "");
    vi.stubEnv("LOCAL_STORAGE_SECRET", "s");
    expect(localStorageConfigFromEnv()).toBeNull();
    vi.stubEnv("LOCAL_STORAGE_ACCESS_KEY_ID", "k");
    expect(localStorageConfigFromEnv()).toMatchObject({
      endpoint: "http://localhost:9000",
      bucket: "dev",
      branchId: null,
      forcePathStyle: true,
    });
  });
});
