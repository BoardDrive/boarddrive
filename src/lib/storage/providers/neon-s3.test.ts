import { beforeEach, describe, expect, it, vi } from "vitest";

// A plain stub rather than vi.fn(): a vi.fn whose implementation rejects has
// its rejected promise reported against the test even when the code under test
// catches it, which would make the "already gone" delete path look broken.
const { s3 } = vi.hoisted(() => ({
  s3: {
    calls: [] as { input: Record<string, unknown> }[],
    reply: (() => Promise.resolve({})) as () => Promise<unknown>,
  },
}));

vi.mock("@aws-sdk/client-s3", () => {
  class Command {
    constructor(public input: Record<string, unknown>) {}
  }
  return {
    S3Client: class {
      send(cmd: { input: Record<string, unknown> }) {
        s3.calls.push(cmd);
        return s3.reply();
      }
    },
    GetObjectCommand: class extends Command {},
    HeadObjectCommand: class extends Command {},
    PutObjectCommand: class extends Command {},
    CopyObjectCommand: class extends Command {},
    DeleteObjectCommand: class extends Command {},
    ListObjectsV2Command: class extends Command {},
  };
});

vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: vi.fn(async () => "https://signed.example/put"),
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

function body() {
  return { transformToWebStream: () => new ReadableStream(), transformToByteArray: async () => new Uint8Array() };
}

describe("neon-s3 getStream byte ranges", () => {
  beforeEach(() => {
    s3.calls = [];
    s3.reply = () => Promise.resolve({});
  });

  it("accepts a 206 whose Content-Range matches the request", async () => {
    const { createS3Store } = await import("./neon-s3");
    s3.reply = async () => ({
      Body: body(),
      ContentRange: "bytes 0-4/11",
      ContentLength: 5,
      ContentType: "application/pdf",
      $metadata: { httpStatusCode: 206 },
    });
    const res = await createS3Store(config).getStream("k", { start: 0, end: 4 });
    expect(res.size).toBe(5);
    expect(s3.calls[0].input).toMatchObject({ Bucket: "files", Key: "k", Range: "bytes=0-4" });
  });

  it("refuses a full-object body served for a range, instead of mislabelling it", async () => {
    const { createS3Store } = await import("./neon-s3");
    s3.reply = async () => ({
      Body: body(),
      ContentLength: 11,
      $metadata: { httpStatusCode: 200 },
    });
    await expect(createS3Store(config).getStream("k", { start: 0, end: 4 })).rejects.toThrow(
      /did not honor the byte range/
    );
  });

  it("accepts a 200 when the requested range is the whole object", async () => {
    const { createS3Store } = await import("./neon-s3");
    s3.reply = async () => ({ Body: body(), ContentLength: 5, $metadata: { httpStatusCode: 200 } });
    await expect(createS3Store(config).getStream("k", { start: 0, end: 4 })).resolves.toBeTruthy();
  });
});

describe("neon-s3 delete and copy", () => {
  beforeEach(() => {
    s3.calls = [];
    s3.reply = () => Promise.resolve({});
  });

  it("treats deleting an already-missing object as success", async () => {
    const { createS3Store } = await import("./neon-s3");
    s3.reply = async () => {
      throw Object.assign(new Error("gone"), { name: "NoSuchKey" });
    };
    await expect(createS3Store(config).delete("k")).resolves.toBeUndefined();
  });

  it("still surfaces a real delete failure", async () => {
    const { createS3Store } = await import("./neon-s3");
    s3.reply = async () => {
      throw Object.assign(new Error("denied"), { name: "AccessDenied" });
    };
    await expect(createS3Store(config).delete("k")).rejects.toThrow("denied");
  });

  it("URL-encodes each key segment in CopySource", async () => {
    const { createS3Store } = await import("./neon-s3");
    s3.reply = async () => ({});
    await createS3Store(config).copy("tenants/t1/a b/c&d.pdf", "tenants/t1/dest.pdf");
    expect(s3.calls[0].input).toMatchObject({
      Bucket: "files",
      Key: "tenants/t1/dest.pdf",
      CopySource: "files/tenants/t1/a%20b/c%26d.pdf",
    });
  });
});
