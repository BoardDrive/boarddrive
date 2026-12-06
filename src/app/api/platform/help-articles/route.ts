/**
 * GET /api/platform/help-articles — the list for the Help Content picker.
 *
 * One row per topic in the static corpus (never per override row), so a
 * topic nobody has ever touched still shows up with its default title.
 */
import { guideVideo } from "@/lib/help/guides";
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { HELP_TOPICS, topicCategoryLabel } from "@/lib/help/registry";
import { loadHelpOverrides } from "@/lib/help/overrides";

export async function GET() {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const overrides = await loadHelpOverrides();

  const articles = HELP_TOPICS.map((topic) => {
    const row = overrides.get(topic.id);
    return {
      id: topic.id,
      category: topicCategoryLabel(topic.id),
      defaultTitle: topic.title,
      effectiveTitle: row?.titleOverride ?? topic.title,
      hasOverride: !!(row?.titleOverride || row?.bodyOverride),
      hasVideo: !!row?.videoStorageKey || !!guideVideo(topic.guide),
    };
  });

  return NextResponse.json({ articles });
}
