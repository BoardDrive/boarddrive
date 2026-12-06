import { describe, it, expect, vi } from "vitest";
import { createHash } from "node:crypto";
import { matchingInlineBytes } from "./inline-bytes";
import { INLINE_INGEST_MAX_BYTES } from "@/lib/constants";

/**
 * The inline copy of an upload is a claim made by the browser; Drive's MD5 is
 * the check. The property under test is that bytes other than the stored file
 * are never used — every mismatch falls back to downloading from Drive.
 */

const md5 = (bytes: Uint8Array<ArrayBuffer>) => createHash("md5").update(bytes).digest("hex");
const fileOf = (bytes: Uint8Array<ArrayBuffer>) => new File([bytes], "agenda.pdf", { type: "application/pdf" });

describe("matchingInlineBytes", () => {
  const bytes = new TextEncoder().encode("%PDF-1.7 board agenda");

  it("returns the bytes when size and MD5 match the Drive file", async () => {
    const result = await matchingInlineBytes(fileOf(bytes), md5(bytes), bytes.length);
    expect(result).not.toBeNull();
    expect(Buffer.compare(result!, Buffer.from(bytes))).toBe(0);
  });

  it("refuses bytes whose MD5 differs, even at the same size", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const other = new TextEncoder().encode("%PDF-1.7 board agendX");
    expect(await matchingInlineBytes(fileOf(other), md5(bytes), bytes.length)).toBeNull();
  });

  it("refuses bytes whose size differs from Drive's", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await matchingInlineBytes(fileOf(bytes), md5(bytes), bytes.length + 1)).toBeNull();
  });

  it("refuses when Drive reports no checksum", async () => {
    expect(await matchingInlineBytes(fileOf(bytes), undefined, bytes.length)).toBeNull();
    expect(await matchingInlineBytes(fileOf(bytes), null, bytes.length)).toBeNull();
  });

  it("refuses when nothing was sent inline", async () => {
    expect(await matchingInlineBytes(null, md5(bytes), bytes.length)).toBeNull();
  });

  it("refuses a file over the inline cap even if it matches", async () => {
    const big = new Uint8Array(INLINE_INGEST_MAX_BYTES + 1);
    expect(await matchingInlineBytes(fileOf(big), md5(big), big.length)).toBeNull();
  });
});
