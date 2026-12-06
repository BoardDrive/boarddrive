/**
 * HTTP byte-range parsing for Drive-backed file proxies.
 *
 * pdf.js issues single `Range: bytes=…` requests; multi-range is rejected with
 * unsatisfiable so callers can return 416.
 */

export interface ByteRange {
  /** Inclusive start byte. */
  start: number;
  /** Inclusive end byte. */
  end: number;
}

export type ParseRangeResult = ByteRange | null | "unsatisfiable";

/**
 * Parse a `Range` request header against a known resource size.
 *
 * @returns `null` when no Range header or not a bytes range (serve full file).
 * @returns `"unsatisfiable"` when the range is invalid or out of bounds (416).
 */
export function parseBytesRange(
  rangeHeader: string | null | undefined,
  totalSize: number
): ParseRangeResult {
  if (!rangeHeader?.trim()) return null;

  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bytes=")) return null;

  const spec = trimmed.slice(6).trim();
  if (!spec || spec.includes(",")) return "unsatisfiable";

  const dash = spec.indexOf("-");
  if (dash === -1) return "unsatisfiable";

  const startStr = spec.slice(0, dash);
  const endStr = spec.slice(dash + 1);

  if (totalSize <= 0) return "unsatisfiable";

  let start: number;
  let end: number;

  if (startStr === "") {
    // Suffix range: bytes=-500
    const suffix = Number(endStr);
    if (!Number.isInteger(suffix) || suffix <= 0) return "unsatisfiable";
    if (suffix > totalSize) {
      start = 0;
      end = totalSize - 1;
    } else {
      start = totalSize - suffix;
      end = totalSize - 1;
    }
  } else {
    start = Number(startStr);
    if (!Number.isInteger(start) || start < 0) return "unsatisfiable";

    if (endStr === "") {
      // Open-ended: bytes=500-
      end = totalSize - 1;
    } else {
      end = Number(endStr);
      if (!Number.isInteger(end) || end < 0) return "unsatisfiable";
    }
  }

  if (start >= totalSize || start > end) return "unsatisfiable";

  end = Math.min(end, totalSize - 1);
  return { start, end };
}

/** Inclusive byte count for a range. */
export function byteRangeLength(range: ByteRange): number {
  return range.end - range.start + 1;
}
