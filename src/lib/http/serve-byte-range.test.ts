import { describe, expect, it } from "vitest";
import { serveByteRange } from "./serve-byte-range";

const TOTAL = 100;

function toStream(bytes: number): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(bytes));
      controller.close();
    },
  });
}

function serve(opts: { rangeHeader?: string | null; headers?: Record<string, string>; method?: string }) {
  return serveByteRange({
    method: opts.method ?? "GET",
    rangeHeader: opts.rangeHeader ?? null,
    totalSize: TOTAL,
    contentType: "application/pdf",
    headers: opts.headers,
    openRange: async (range) => ({ stream: toStream(range.end - range.start + 1) }),
  });
}

// A shared cache that does not key on Range serves one request's bytes to a
// different request's range — silent corruption pdf.js renders as a blank page.
describe("serveByteRange Vary", () => {
  it("varies on Range for full, partial, and unsatisfiable responses", async () => {
    const full = await serve({});
    const partial = await serve({ rangeHeader: "bytes=0-9" });
    const unsatisfiable = await serve({ rangeHeader: `bytes=${TOTAL + 10}-` });

    expect(full.status).toBe(200);
    expect(partial.status).toBe(206);
    expect(unsatisfiable.status).toBe(416);
    for (const res of [full, partial, unsatisfiable]) {
      expect(res.headers.get("vary")).toBe("Range");
    }
  });

  it("keeps a caller's own vary-by instead of replacing it", async () => {
    const res = await serve({ headers: { Vary: "Cookie" } });
    expect(res.headers.get("vary")).toBe("Cookie, Range");
  });

  it("does not repeat Range when the caller already varies on it", async () => {
    const res = await serve({ headers: { Vary: "Range" } });
    expect(res.headers.get("vary")).toBe("Range");

    const combined = await serve({ headers: { Vary: "Cookie, Range" } });
    expect(combined.headers.get("vary")).toBe("Cookie, Range");
  });
});
