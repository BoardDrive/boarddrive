import { describe, expect, it } from "vitest";
import { byteRangeLength, parseBytesRange } from "./byte-range";

describe("parseBytesRange", () => {
  const size = 1000;

  it("returns null when header is absent", () => {
    expect(parseBytesRange(null, size)).toBeNull();
    expect(parseBytesRange(undefined, size)).toBeNull();
    expect(parseBytesRange("", size)).toBeNull();
  });

  it("parses closed range", () => {
    expect(parseBytesRange("bytes=0-499", size)).toEqual({ start: 0, end: 499 });
    expect(parseBytesRange("bytes=500-999", size)).toEqual({ start: 500, end: 999 });
  });

  it("parses open-ended range", () => {
    expect(parseBytesRange("bytes=500-", size)).toEqual({ start: 500, end: 999 });
  });

  it("parses suffix range", () => {
    expect(parseBytesRange("bytes=-200", size)).toEqual({ start: 800, end: 999 });
  });

  it("clamps suffix longer than file", () => {
    expect(parseBytesRange("bytes=-2000", size)).toEqual({ start: 0, end: 999 });
  });

  it("clamps end past EOF", () => {
    expect(parseBytesRange("bytes=900-1500", size)).toEqual({ start: 900, end: 999 });
  });

  it("rejects multi-range", () => {
    expect(parseBytesRange("bytes=0-1,2-3", size)).toBe("unsatisfiable");
  });

  it("rejects out-of-range start", () => {
    expect(parseBytesRange("bytes=1000-", size)).toBe("unsatisfiable");
    expect(parseBytesRange("bytes=1001-2000", size)).toBe("unsatisfiable");
  });

  it("rejects inverted range", () => {
    expect(parseBytesRange("bytes=500-400", size)).toBe("unsatisfiable");
  });

  it("rejects zero size", () => {
    expect(parseBytesRange("bytes=0-10", 0)).toBe("unsatisfiable");
  });
});

describe("byteRangeLength", () => {
  it("counts inclusive bytes", () => {
    expect(byteRangeLength({ start: 0, end: 499 })).toBe(500);
    expect(byteRangeLength({ start: 10, end: 10 })).toBe(1);
  });
});
