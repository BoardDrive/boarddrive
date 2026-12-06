import { afterEach, describe, expect, it } from "vitest";
import { multipartCreate } from "./drive";

/**
 * Minutes exports failed in production with "Unsupported content with type:
 * …wordprocessingml.document" once Vercel moved us to Node 26 (2026-10-29):
 * googleapis sent the multipart body as a stream with no Content-Length, and
 * Node 26's `fetch` sends that over HTTP/2, which Drive's upload service
 * refused. `multipartCreate` sends one Buffer instead. These tests hold it to
 * that, and to sending the bytes even with a global `window` defined (which
 * would make googleapis' own builder drop non-string parts).
 */

type Captured = { url: string; params: Record<string, unknown>; headers: Record<string, string>; data: Buffer };

function fakeAuth(captured: Captured[]) {
  return {
    async request<T>(opts: Captured): Promise<{ data: T }> {
      captured.push(opts);
      return { data: { id: "file-1" } as T };
    },
  };
}

const g = globalThis as { window?: unknown };

afterEach(() => {
  delete g.window;
});

describe("multipartCreate", () => {
  for (const withWindow of [false, true]) {
    it(`sends the full file bytes${withWindow ? " with a global window defined" : ""}`, async () => {
      if (withWindow) g.window = globalThis;
      const bytes = Buffer.concat([Buffer.from("PK\x03\x04", "binary"), Buffer.alloc(50_000, 7)]);
      const captured: Captured[] = [];

      const data = await multipartCreate<{ id: string }>(
        fakeAuth(captured) as never,
        { name: "Minutes", mimeType: "application/vnd.google-apps.document", parents: ["folder-1"] },
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        bytes,
        "id"
      );

      expect(data.id).toBe("file-1");
      const req = captured[0];
      // A Buffer, not a stream: fetch derives Content-Length from it.
      expect(Buffer.isBuffer(req.data)).toBe(true);
      expect(req.url).toBe("https://www.googleapis.com/upload/drive/v3/files");
      expect(req.params).toMatchObject({ uploadType: "multipart", supportsAllDrives: true, fields: "id" });

      const boundary = /boundary=(.+)$/.exec(req.headers["content-type"])![1];
      const parts = req.data.toString("latin1").split(`--${boundary}`);
      // preamble, metadata, media, closing "--"
      expect(parts).toHaveLength(4);
      expect(parts[1]).toContain('"mimeType":"application/vnd.google-apps.document"');
      expect(parts[1]).toContain('"parents":["folder-1"]');
      expect(parts[2]).toContain("content-type: application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      expect(req.data.includes(bytes)).toBe(true);
      expect(parts[3]).toBe("--");
    });
  }
});
