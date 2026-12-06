import { beforeEach, describe, expect, it, vi } from "vitest";
import { HostedStorageUnavailableError, MissingTenantError } from "./types";

const { configs } = vi.hoisted(() => ({
  configs: new Map<string, unknown>(),
}));

vi.mock("./tenant-storage-config", () => ({
  getHostedStorageConfig: async (tenantId: string) => configs.get(tenantId) ?? null,
  hasHostedStorage: async (tenantId: string) => configs.has(tenantId),
}));

const config = {
  endpoint: "https://br-test.storage.c-1.us-east-1.aws.neon.tech",
  region: "us-east-1",
  bucket: "files",
  forcePathStyle: true,
  branchId: "br-test",
  accessKeyId: "nak_test",
  secretAccessKey: "nsk_test",
};

describe("tenantStore", () => {
  beforeEach(() => {
    configs.clear();
  });

  it("throws HostedStorageUnavailableError for a district with no bucket", async () => {
    const { tenantStore } = await import("./tenant-store");
    await expect(tenantStore("no-bucket")).rejects.toBeInstanceOf(HostedStorageUnavailableError);
  });

  it("refuses to run without a tenant rather than guessing one", async () => {
    const { tenantStore } = await import("./tenant-store");
    await expect(tenantStore("")).rejects.toBeInstanceOf(MissingTenantError);
  });

  it("returns the same client for a district until its settings change", async () => {
    const { tenantStore } = await import("./tenant-store");
    configs.set("t1", config);
    const first = await tenantStore("t1");
    expect(await tenantStore("t1")).toBe(first);
    configs.set("t1", { ...config, secretAccessKey: "nsk_rotated" });
    expect(await tenantStore("t1")).not.toBe(first);
  });

  it("never hands one district another district's client", async () => {
    const { tenantStore } = await import("./tenant-store");
    configs.set("t1", config);
    configs.set("t2", { ...config, endpoint: "https://br-other.storage.c-1.us-east-1.aws.neon.tech" });
    expect(await tenantStore("t1")).not.toBe(await tenantStore("t2"));
  });
});

describe("storeForRef", () => {
  beforeEach(() => {
    configs.clear();
    configs.set("t1", config);
  });

  it("reads a neon row from the district's own store", async () => {
    const { storeForRef, tenantStore } = await import("./tenant-store");
    const store = await storeForRef({ kind: "hosted", provider: "neon", key: "tenants/t1/x" }, "t1");
    expect(store).toBe(await tenantStore("t1"));
  });

  it("answers not-available for a row left on Vercel Blob instead of reading it", async () => {
    const { storeForRef } = await import("./tenant-store");
    await expect(
      storeForRef({ kind: "hosted", provider: "vercel_blob", key: "tenants/t1/x" }, "t1")
    ).rejects.toBeInstanceOf(HostedStorageUnavailableError);
  });
});

describe("tenantHostedStorageAvailable", () => {
  it("is false with no tenant, and follows the bucket record otherwise", async () => {
    const { tenantHostedStorageAvailable } = await import("./tenant-store");
    configs.clear();
    expect(await tenantHostedStorageAvailable("")).toBe(false);
    expect(await tenantHostedStorageAvailable("t1")).toBe(false);
    configs.set("t1", config);
    expect(await tenantHostedStorageAvailable("t1")).toBe(true);
  });
});

describe("hostedObjectAlreadyGone", () => {
  it("recognises S3 not-found errors and nothing else", async () => {
    const { hostedObjectAlreadyGone } = await import("./tenant-store");
    expect(hostedObjectAlreadyGone({ name: "NoSuchKey" })).toBe(true);
    expect(hostedObjectAlreadyGone({ name: "NotFound" })).toBe(true);
    expect(hostedObjectAlreadyGone({ name: "X", $metadata: { httpStatusCode: 404 } })).toBe(true);
    expect(hostedObjectAlreadyGone({ name: "AccessDenied", $metadata: { httpStatusCode: 403 } })).toBe(false);
    expect(hostedObjectAlreadyGone(new Error("boom"))).toBe(false);
  });
});
