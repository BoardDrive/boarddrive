import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const get = vi.fn();
const put = vi.fn();

vi.mock("@vercel/blob", () => ({
  get: (...args: unknown[]) => get(...args),
  put: (...args: unknown[]) => put(...args),
  del: vi.fn(),
  list: vi.fn(),
  copy: vi.fn(),
  head: vi.fn(),
  BlobNotFoundError: class BlobNotFoundError extends Error {},
}));

describe("blobGetStream", () => {
  beforeEach(() => {
    get.mockReset();
    get.mockResolvedValue({
      stream: new ReadableStream(),
      blob: { size: 100, contentType: "application/pdf" },
    });
  });

  it("forwards a Range header to Blob get()", async () => {
    const { blobGetStream } = await import("./vercel-blob");
    await blobGetStream("tenants/t1/incoming/a.pdf", { start: 0, end: 99 });
    expect(get).toHaveBeenCalledWith(
      "tenants/t1/incoming/a.pdf",
      expect.objectContaining({
        access: "private",
        headers: { Range: "bytes=0-99" },
      })
    );
  });

  it("omits Range when no byte range is requested", async () => {
    const { blobGetStream } = await import("./vercel-blob");
    await blobGetStream("tenants/t1/incoming/a.pdf");
    expect(get).toHaveBeenCalledWith(
      "tenants/t1/incoming/a.pdf",
      expect.objectContaining({
        access: "private",
        headers: {},
      })
    );
  });

  it("accepts a partial response confirmed by Content-Range", async () => {
    get.mockResolvedValue({
      stream: new ReadableStream(),
      headers: new Headers({ "content-range": "bytes 10-19/100" }),
      blob: { size: 10, contentType: "application/pdf" },
    });
    const { blobGetStream } = await import("./vercel-blob");
    await expect(
      blobGetStream("tenants/t1/incoming/a.pdf", { start: 10, end: 19 })
    ).resolves.toMatchObject({ size: 10 });
  });

  it("throws when the store ignores a proper-subset Range (full body under a 206 label)", async () => {
    // No Content-Range and a body the size of the whole object: streaming it
    // would hand pdf.js the file's first 10 bytes labeled as bytes 10-19.
    get.mockResolvedValue({
      stream: new ReadableStream(),
      headers: new Headers(),
      blob: { size: 100, contentType: "application/pdf" },
    });
    const { blobGetStream } = await import("./vercel-blob");
    await expect(
      blobGetStream("tenants/t1/incoming/a.pdf", { start: 10, end: 19 })
    ).rejects.toThrow(/did not honor the byte range/);
  });
});

describe("hostedStorageConfigured", () => {
  const keys = ["BLOB_READ_WRITE_TOKEN", "BLOB_STORE_ID", "BLOB_WEBHOOK_PUBLIC_KEY", "VERCEL"] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of keys) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of keys) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("is false with nothing configured", async () => {
    const { hostedStorageConfigured } = await import("./vercel-blob");
    expect(hostedStorageConfigured()).toBe(false);
  });

  it("does not treat VERCEL alone as a configured store", async () => {
    process.env.VERCEL = "1";
    const { hostedStorageConfigured } = await import("./vercel-blob");
    expect(hostedStorageConfigured()).toBe(false);
  });

  it("accepts the keyless pair a linked private store provisions", async () => {
    // What Vercel injects for a private store: no long-lived token, OIDC for
    // issueSignedToken plus the webhook key handleUploadPresigned demands.
    process.env.BLOB_STORE_ID = "store_123";
    process.env.BLOB_WEBHOOK_PUBLIC_KEY = "-----BEGIN PUBLIC KEY-----";
    const { hostedStorageConfigured } = await import("./vercel-blob");
    expect(hostedStorageConfigured()).toBe(true);
  });

  it("accepts a read-write token paired with the webhook key", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_test";
    process.env.BLOB_WEBHOOK_PUBLIC_KEY = "-----BEGIN PUBLIC KEY-----";
    const { hostedStorageConfigured } = await import("./vercel-blob");
    expect(hostedStorageConfigured()).toBe(true);
  });

  it("is false without the webhook key — handleUploadPresigned throws on it", async () => {
    process.env.BLOB_STORE_ID = "store_123";
    process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_test";
    const { hostedStorageConfigured } = await import("./vercel-blob");
    expect(hostedStorageConfigured()).toBe(false);
  });

  it("is false with only the webhook key — issueSignedToken has no store to talk to", async () => {
    process.env.BLOB_WEBHOOK_PUBLIC_KEY = "-----BEGIN PUBLIC KEY-----";
    const { hostedStorageConfigured } = await import("./vercel-blob");
    expect(hostedStorageConfigured()).toBe(false);
  });
});

describe("hostedStorageReachable", () => {
  const keys = ["BLOB_READ_WRITE_TOKEN", "BLOB_STORE_ID"] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of keys) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of keys) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("accepts a store id alone, so cleanup survives the token being removed", async () => {
    process.env.BLOB_STORE_ID = "store_123";
    const { hostedStorageReachable } = await import("./vercel-blob");
    expect(hostedStorageReachable()).toBe(true);
  });

  it("accepts a token alone", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_test";
    const { hostedStorageReachable } = await import("./vercel-blob");
    expect(hostedStorageReachable()).toBe(true);
  });

  it("is false with neither", async () => {
    const { hostedStorageReachable } = await import("./vercel-blob");
    expect(hostedStorageReachable()).toBe(false);
  });
});

describe("hostedObjectAlreadyGone", () => {
  it("treats BlobNotFoundError and 404-not-found messages as already deleted", async () => {
    const { hostedObjectAlreadyGone } = await import("./vercel-blob");
    const { BlobNotFoundError } = await import("@vercel/blob");
    expect(hostedObjectAlreadyGone(new BlobNotFoundError())).toBe(true);
    expect(hostedObjectAlreadyGone(new Error("Blob not found (404)"))).toBe(true);
    expect(hostedObjectAlreadyGone(new Error("permission denied"))).toBe(false);
  });
});
