import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

/**
 * The routes a PDF viewer opens must size the response from the recorded
 * `fileSize` (`immutableSize: true`) rather than asking storage per request.
 *
 * pdf.js issues dozens of Range requests per document view. Without this flag
 * each one costs a metadata call to the district's bucket before any bytes
 * move — slower to open, and on a metered store, dozens of billed operations
 * per view. Sound for all three because each object is written once under a
 * fresh key before its size is recorded (see serveStoredFile's doc comment).
 *
 * Also asserted: each route maps HostedStorageUnavailableError to the 503 the
 * UI understands. A district with no bucket, or a row left on a backend
 * district files no longer use, must read as "not available" rather than 502.
 * That mapping only works under `return await` — a bare `return` of the
 * promise lets the rejection escape the route's catch.
 *
 * A source-level assertion, like drive-artifact-writes.test.ts: what needs
 * guarding is that the flag stays PRESENT in each path.
 */
const SERVE_ROUTES = [
  "src/app/api/attachments/[attachmentId]/file/route.ts",
  "src/app/api/meetings/[id]/minutes-file/download/route.ts",
  "src/app/api/policies/documents/[documentId]/file/route.ts",
];

describe("hosted file serve routes", () => {
  it.each(SERVE_ROUTES)("%s passes immutableSize", (file) => {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    expect(source).toContain("immutableSize: true");
  });

  it.each(SERVE_ROUTES)("%s awaits serveStoredFile inside its try", (file) => {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    expect(source).toContain("return await serveStoredFile(");
    expect(source).not.toMatch(/return serveStoredFile\(/);
  });

  it.each(SERVE_ROUTES)("%s answers unavailable storage with the 503", (file) => {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    expect(source).toContain("err instanceof HostedStorageUnavailableError");
    expect(source).toContain("hostedStorageUnavailableResponse()");
  });
});
