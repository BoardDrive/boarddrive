/**
 * GET /api/platform/help-articles/[topicId] — one topic's defaults + current
 *   override + video metadata, for the Help Content editor.
 * PUT /api/platform/help-articles/[topicId] — save title/body overrides.
 *
 * An empty (or whitespace-only) title/body is stored as `null`, which is the
 * only way an override resets to the code default — there's no separate
 * reset control. onConflictDoUpdate mirrors the platformSettings PUT.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getControlDb } from "@/lib/db/control";
import { helpArticleOverrides } from "@/lib/db/control-schema";
import { HELP_TOPICS, topicCategoryLabel } from "@/lib/help/registry";
import { loadHelpOverride, clearHelpOverridesCache } from "@/lib/help/overrides";

function findTopic(topicId: string) {
  return HELP_TOPICS.find((t) => t.id === topicId);
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ topicId: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const { topicId } = await params;
  const topic = findTopic(topicId);
  if (!topic) {
    return NextResponse.json({ error: "Unknown help topic" }, { status: 404 });
  }

  const row = await loadHelpOverride(topicId);

  return NextResponse.json({
    article: {
      id: topic.id,
      category: topicCategoryLabel(topic.id),
      defaultTitle: topic.title,
      defaultBody: topic.body,
      titleOverride: row?.titleOverride ?? null,
      bodyOverride: row?.bodyOverride ?? null,
      video: row?.videoStorageKey
        ? {
            fileName: row.videoFileName,
            contentType: row.videoContentType,
            sizeBytes: row.videoSizeBytes,
          }
        : null,
    },
  });
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ topicId: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const { topicId } = await params;
  const topic = findTopic(topicId);
  if (!topic) {
    return NextResponse.json({ error: "Unknown help topic" }, { status: 404 });
  }

  const body = (await request.json().catch(() => null)) as { title?: unknown; body?: unknown } | null;
  if (typeof body?.title !== "string" || typeof body?.body !== "string") {
    return NextResponse.json({ error: "title and body are required strings" }, { status: 400 });
  }

  const titleOverride = body.title.trim() || null;
  const bodyOverride = body.body.trim() || null;

  const db = getControlDb();
  const now = new Date();
  await db
    .insert(helpArticleOverrides)
    .values({
      topicId,
      titleOverride,
      bodyOverride,
      updatedByEmail: result.user.email,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: helpArticleOverrides.topicId,
      set: { titleOverride, bodyOverride, updatedByEmail: result.user.email, updatedAt: now },
    });

  clearHelpOverridesCache();

  return NextResponse.json({
    article: { id: topic.id, titleOverride, bodyOverride },
  });
}
