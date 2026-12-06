/**
 * PUT    /api/platform/help-articles/[topicId]/video — commit an uploaded video
 * DELETE /api/platform/help-articles/[topicId]/video — remove the attached video
 *
 * The browser has already PUT the bytes to Blob via the presigned upload-token
 * route; PUT here just re-proves the key belongs to this topic and records it,
 * matching the pattern in /api/policies/documents. Cleanup is synchronous
 * (`blobDelete` in the same request), since this key lives outside
 * `tenants/*` and the tenant orphan-sweep cron never sees it.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getControlDb } from "@/lib/db/control";
import { helpArticleOverrides } from "@/lib/db/control-schema";
import { eq } from "drizzle-orm";
import { HELP_TOPICS } from "@/lib/help/registry";
import { clearHelpOverridesCache, loadHelpOverride } from "@/lib/help/overrides";
import { assertKeyForPlatformHelp } from "@/lib/storage/paths";
import { blobDelete } from "@/lib/storage/providers/vercel-blob";

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ topicId: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const { topicId } = await params;
  if (!HELP_TOPICS.some((t) => t.id === topicId)) {
    return NextResponse.json({ error: "Unknown help topic" }, { status: 404 });
  }

  const body = (await request.json().catch(() => null)) as {
    storageKey?: unknown;
    fileName?: unknown;
    contentType?: unknown;
    sizeBytes?: unknown;
  } | null;

  const storageKey = typeof body?.storageKey === "string" ? body.storageKey : "";
  const fileName = typeof body?.fileName === "string" ? body.fileName : "";
  const contentType = typeof body?.contentType === "string" ? body.contentType : "";
  const sizeBytes = typeof body?.sizeBytes === "number" ? body.sizeBytes : null;

  if (!storageKey || !fileName || !contentType) {
    return NextResponse.json(
      { error: "storageKey, fileName, and contentType are required" },
      { status: 400 }
    );
  }

  try {
    assertKeyForPlatformHelp(storageKey, topicId);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid storage key" },
      { status: 403 }
    );
  }

  const previous = await loadHelpOverride(topicId);
  const previousKey = previous?.videoStorageKey;

  const db = getControlDb();
  const now = new Date();
  await db
    .insert(helpArticleOverrides)
    .values({
      topicId,
      videoStorageKey: storageKey,
      videoFileName: fileName,
      videoContentType: contentType,
      videoSizeBytes: sizeBytes,
      updatedByEmail: result.user.email,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: helpArticleOverrides.topicId,
      set: {
        videoStorageKey: storageKey,
        videoFileName: fileName,
        videoContentType: contentType,
        videoSizeBytes: sizeBytes,
        updatedByEmail: result.user.email,
        updatedAt: now,
      },
    });

  clearHelpOverridesCache();

  // Replacing a video: drop the old object only after the new one is
  // recorded, so a crash between the two steps leaves the previous video
  // still playable rather than a topic with neither.
  if (previousKey && previousKey !== storageKey) {
    await blobDelete(previousKey);
  }

  return NextResponse.json({ video: { fileName, contentType, sizeBytes } });
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ topicId: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const { topicId } = await params;
  const row = await loadHelpOverride(topicId);
  if (!row?.videoStorageKey) {
    return NextResponse.json({ ok: true });
  }

  const db = getControlDb();
  await db
    .update(helpArticleOverrides)
    .set({
      videoStorageKey: null,
      videoFileName: null,
      videoContentType: null,
      videoSizeBytes: null,
      updatedByEmail: result.user.email,
      updatedAt: new Date(),
    })
    .where(eq(helpArticleOverrides.topicId, topicId));

  clearHelpOverridesCache();
  await blobDelete(row.videoStorageKey);

  return NextResponse.json({ ok: true });
}
