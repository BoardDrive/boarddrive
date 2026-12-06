/**
 * GET /api/help/topics/[topicId]/video — stream a help article's attached
 * video, with HTTP range support (native <video> seeking).
 *
 * Gated with requireAuth() only — no PLATFORM_ADMIN check. PLATFORM_ADMIN
 * passes requireAuth() with no tenant context required (see resolveAuth() in
 * api-auth.ts: "/platform/* is intentionally unslugged"), so this one route
 * correctly serves both the platform admin's own preview in the settings
 * editor and every tenant member's in-app playback of the same file.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { loadHelpOverride } from "@/lib/help/overrides";
import { assertKeyForPlatformHelp } from "@/lib/storage/paths";
import { blobGetStream, blobHead } from "@/lib/storage/providers/vercel-blob";
import { serveByteRange } from "@/lib/http/serve-byte-range";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ topicId: string }> }
) {
  const result = await requireAuth();
  if ("response" in result) return result.response;

  const { topicId } = await params;
  const row = await loadHelpOverride(topicId);
  if (!row?.videoStorageKey) {
    return NextResponse.json({ error: "No video for this topic" }, { status: 404 });
  }

  assertKeyForPlatformHelp(row.videoStorageKey, topicId);

  const totalSize = row.videoSizeBytes || (await blobHead(row.videoStorageKey)).size;
  const fileName = row.videoFileName || `${topicId}.mp4`;

  return serveByteRange({
    method: request.method,
    rangeHeader: request.headers.get("range"),
    totalSize,
    contentType: row.videoContentType || "video/mp4",
    headers: {
      "Content-Disposition": `inline; filename="${fileName.replace(/"/g, "")}"`,
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
    openRange: (range) => blobGetStream(row.videoStorageKey!, range),
  });
}
