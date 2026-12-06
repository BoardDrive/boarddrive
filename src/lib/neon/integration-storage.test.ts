import { describe, expect, it } from "vitest";
import { integrationStorageEnv, provisionStorageFromIntegrationEnv } from "./storage";

/**
 * Neon's Vercel integration syncs an object-storage credential as AWS_*
 * variables; a district's own copy sets up file storage from it with no API key.
 */

const ENV = {
  AWS_ACCESS_KEY_ID: "kid",
  AWS_SECRET_ACCESS_KEY: "secret",
  AWS_ENDPOINT_URL_S3: "https://storage.example.neon.tech",
  AWS_REGION: "us-east-1",
};

describe("integrationStorageEnv", () => {
  it("reads the integration's credential", () => {
    expect(integrationStorageEnv(ENV)).toEqual({
      endpoint: "https://storage.example.neon.tech",
      region: "us-east-1",
      accessKeyId: "kid",
      secretAccessKey: "secret",
      bucket: null,
    });
  });

  it("is null when any part is missing", () => {
    for (const key of Object.keys(ENV)) {
      expect(integrationStorageEnv({ ...ENV, [key]: "" })).toBeNull();
    }
  });
});

describe("provisionStorageFromIntegrationEnv", () => {
  function fakeClient(headFails: { name: string } | null) {
    const sent: string[] = [];
    return {
      sent,
      make: () => ({
        send: async (cmd: { constructor: { name: string }; input: { Bucket?: string } }) => {
          sent.push(`${cmd.constructor.name}:${cmd.input.Bucket}`);
          if (cmd.constructor.name === "HeadBucketCommand" && headFails) throw headFails;
          return {};
        },
      }),
    };
  }

  it("uses BoardDrive's files bucket when it exists, and allows browser uploads", async () => {
    const c = fakeClient(null);
    const config = await provisionStorageFromIntegrationEnv(ENV, c.make as never);
    expect(config).toMatchObject({ bucket: "files", endpoint: ENV.AWS_ENDPOINT_URL_S3, accessKeyId: "kid" });
    expect(c.sent).toEqual(["HeadBucketCommand:files", "PutBucketCorsCommand:files"]);
  });

  it("creates the bucket when it is missing", async () => {
    const c = fakeClient({ name: "NotFound" });
    await provisionStorageFromIntegrationEnv(ENV, c.make as never);
    expect(c.sent).toEqual(["HeadBucketCommand:files", "CreateBucketCommand:files", "PutBucketCorsCommand:files"]);
  });

  it("uses a bucket the integration names", async () => {
    const c = fakeClient(null);
    const config = await provisionStorageFromIntegrationEnv({ ...ENV, NEON_STORAGE_BUCKET: "app" }, c.make as never);
    expect(config?.bucket).toBe("app");
  });

  it("does nothing without the credential", async () => {
    const c = fakeClient(null);
    expect(await provisionStorageFromIntegrationEnv({}, c.make as never)).toBeNull();
    expect(c.sent).toEqual([]);
  });

  it("does not swallow a refused credential", async () => {
    const c = fakeClient({ name: "AccessDenied" });
    await expect(provisionStorageFromIntegrationEnv(ENV, c.make as never)).rejects.toMatchObject({ name: "AccessDenied" });
  });
});
