import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { incomingAttachmentPath, incomingPolicyPath } from "./paths";
import { DEFAULT_STORAGE_PROVIDER } from "./types";

type Stored = { body: Buffer; contentType: string };

const { store } = vi.hoisted(() => ({
  store: new Map<string, Stored>(),
}));

function toStream(buf: Buffer): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      if (buf.length > 0) controller.enqueue(new Uint8Array(buf));
      controller.close();
    },
  });
}

// The seam files.ts reads through: one district's store. An in-memory fake
// stands in for the Neon bucket so the facade is exercised end to end.
const { fakeStore } = vi.hoisted(() => {
  const fakeStore = {
    put: async (key: string, body: Buffer | Uint8Array, contentType: string) => {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
      store.set(key, { body: buf, contentType });
      return { key, size: buf.length };
    },
    head: async (key: string) => {
      const row = store.get(key);
      if (!row) throw new Error("not found");
      return { size: row.body.length, contentType: row.contentType };
    },
    getBuffer: async (key: string) => {
      const row = store.get(key);
      if (!row) throw new Error("not found");
      return row.body;
    },
    getStream: async (key: string, range?: { start: number; end: number }) => {
      const row = store.get(key);
      if (!row) throw new Error("not found");
      const start = range?.start ?? 0;
      const end = range?.end ?? row.body.length - 1;
      const slice = row.body.subarray(start, end + 1);
      return { stream: toStream(slice), size: slice.length, contentType: row.contentType };
    },
    copy: async (from: string, to: string) => {
      const row = store.get(from);
      if (!row) throw new Error("not found");
      store.set(to, { body: Buffer.from(row.body), contentType: row.contentType });
      return { key: to };
    },
    delete: async (key: string) => {
      store.delete(key);
    },
  };
  return { fakeStore };
});

vi.mock("./tenant-store", () => ({
  tenantStore: async () => fakeStore,
  storeForRef: async () => fakeStore,
}));

function fakeRequest(range?: string): NextRequest {
  return {
    method: "GET",
    headers: {
      get(name: string) {
        if (name.toLowerCase() === "range") return range ?? null;
        return null;
      },
    },
  } as unknown as NextRequest;
}

describe("hosted storage facade (in-memory district store)", () => {
  beforeEach(() => {
    store.clear();
  });

  it("puts, range-serves, copies, and deletes hosted bytes", async () => {
    const {
      putHostedFile,
      serveStoredFile,
      copyStoredFile,
      deleteStoredFile,
      getFileBuffer,
    } = await import("./files");

    const tenantId = "t1";
    const key = incomingAttachmentPath({
      tenantId,
      meetingId: "src-meeting",
      sectionId: "src-section",
      itemId: "src-item",
      uploadId: "u1",
      fileName: "packet.pdf",
    });
    const body = Buffer.from("hello world");
    const put = await putHostedFile({
      tenantId,
      key,
      buffer: body,
      contentType: "application/pdf",
    });
    expect(put).toEqual({ key, size: body.length });

    const ranged = await serveStoredFile({
      request: fakeRequest("bytes=0-4"),
      ref: { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key },
      tenantId,
      fileSize: body.length,
      contentType: "application/pdf",
      disposition: "inline",
      cacheControl: "private",
    });
    expect(ranged.status).toBe(206);
    expect(Buffer.from(await ranged.arrayBuffer()).toString()).toBe("hello");

    const destKey = incomingAttachmentPath({
      tenantId,
      meetingId: "dest-meeting",
      sectionId: "dest-section",
      itemId: "dest-item",
      uploadId: "copy-1",
      fileName: "packet.pdf",
    });
    const copied = await copyStoredFile(
      { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key },
      tenantId,
      { fileName: "packet.pdf", hostedKey: destKey }
    );
    expect(copied).toEqual({
      kind: "hosted",
      provider: DEFAULT_STORAGE_PROVIDER,
      key: destKey,
    });
    expect(destKey).toContain("dest-meeting");
    expect(destKey).not.toContain("src-meeting");

    const copiedBytes = await getFileBuffer(
      { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key: destKey },
      tenantId
    );
    expect(copiedBytes.equals(body)).toBe(true);

    await deleteStoredFile(
      { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key },
      tenantId
    );
    await expect(
      getFileBuffer({ kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key }, tenantId)
    ).rejects.toThrow("not found");
    const destStillThere = await getFileBuffer(
      { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key: destKey },
      tenantId
    );
    expect(destStillThere.equals(body)).toBe(true);
  });
});

describe("serveStoredFile immutableSize", () => {
  it("serves a correct range without a metadata call, and still honours the head otherwise", async () => {
    const { putHostedFile, serveStoredFile } = await import("./files");
    const headSpy = vi.spyOn(fakeStore, "head");

    const tenantId = "t1";
    const key = incomingPolicyPath({
      tenantId,
      uploadId: "u-immutable",
      fileName: "manual.pdf",
    });
    const body = Buffer.from("hello world");
    await putHostedFile({ tenantId, key, buffer: body, contentType: "application/pdf" });

    headSpy.mockClear();
    const ranged = await serveStoredFile({
      request: fakeRequest("bytes=0-4"),
      ref: { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key },
      tenantId,
      fileSize: body.length,
      contentType: "application/pdf",
      disposition: "inline",
      cacheControl: "private",
      immutableSize: true,
    });

    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-range")).toBe(`bytes 0-4/${body.length}`);
    expect(Buffer.from(await ranged.arrayBuffer()).toString()).toBe("hello");
    // The whole point: pdf.js issues dozens of these per view.
    expect(headSpy).not.toHaveBeenCalled();

    headSpy.mockClear();
    await serveStoredFile({
      request: fakeRequest("bytes=0-4"),
      ref: { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key },
      tenantId,
      fileSize: body.length,
      contentType: "application/pdf",
      disposition: "inline",
      cacheControl: "private",
    });
    expect(headSpy).toHaveBeenCalledTimes(1);
  });
});
