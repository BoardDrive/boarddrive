import { NextResponse } from "next/server";
import {
  byteRangeLength,
  parseBytesRange,
  type ByteRange,
} from "./byte-range";

export interface ServeByteRangeOptions {
  method: string;
  rangeHeader: string | null;
  totalSize: number;
  contentType: string;
  headers?: Record<string, string>;
  openRange: (range: ByteRange) => Promise<{
    stream: ReadableStream;
    contentLength?: string | null;
  }>;
}

/** Add `Range` to a caller's own vary-by instead of replacing it. */
function withRangeVary(callerVary: string | undefined): string {
  if (!callerVary) return "Range";
  return /(^|,)\s*range\s*(,|$)/i.test(callerVary) ? callerVary : `${callerVary}, Range`;
}

/**
 * Serve a byte-addressable resource with HTTP range support.
 *
 * - No Range → 200 full body
 * - Valid Range → 206 partial
 * - Invalid Range → 416
 * - HEAD → same headers, no body
 */
export async function serveByteRange(
  opts: ServeByteRangeOptions
): Promise<NextResponse> {
  const { method, rangeHeader, totalSize, contentType, openRange } = opts;
  const baseHeaders: Record<string, string> = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    ...opts.headers,
    // A shared cache in front of us (e.g. Vercel's Edge Network, engaged by a
    // public Cache-Control) keys on the URL alone unless told otherwise. Two
    // requests for the same URL with different Range headers would otherwise
    // collide in that cache, and the second gets served the first's bytes
    // under a Content-Range claiming the range it actually asked for — silent
    // corruption, not a miss. pdf.js's canvas renderer is the client that
    // notices: it issues many distinct Range requests per document and blanks
    // out (no visible error) when a later one comes back mismatched.
    //
    // Set after the spread, and merged rather than assigned, so neither this
    // nor a caller's own vary-by can silently drop the other.
    Vary: withRangeVary(opts.headers?.Vary),
  };

  if (totalSize <= 0) {
    return new NextResponse(null, {
      status: method === "HEAD" ? 200 : 502,
      headers: baseHeaders,
    });
  }

  const parsed = parseBytesRange(rangeHeader, totalSize);

  if (parsed === "unsatisfiable") {
    return new NextResponse(null, {
      status: 416,
      headers: {
        ...baseHeaders,
        "Content-Range": `bytes */${totalSize}`,
      },
    });
  }

  const range: ByteRange = parsed ?? { start: 0, end: totalSize - 1 };
  const isPartial = parsed !== null;
  const length = byteRangeLength(range);

  const responseHeaders: Record<string, string> = {
    ...baseHeaders,
    "Content-Length": String(length),
  };

  if (isPartial) {
    responseHeaders["Content-Range"] = `bytes ${range.start}-${range.end}/${totalSize}`;
  }

  if (method === "HEAD") {
    return new NextResponse(null, {
      status: isPartial ? 206 : 200,
      headers: responseHeaders,
    });
  }

  const { stream } = await openRange(range);
  return new NextResponse(stream, {
    status: isPartial ? 206 : 200,
    headers: responseHeaders,
  });
}
