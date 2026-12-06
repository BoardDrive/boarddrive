/**
 * The district channel's three most recent YouTube uploads, for the AI Minute
 * Maker's YouTube tab.
 *
 * Shown as links to open, not values to fill in: the secretary confirms on
 * YouTube that it is the right meeting and that captions are available, then
 * pastes the URL. So this makes no caption claim and spends no Supadata
 * credit — see src/lib/youtube-feed.ts.
 *
 * Meeting-scoped with the same gate as youtube-captions, which it sits beside;
 * it reads no meeting data. A recordings link that is not a YouTube channel,
 * or a feed that cannot be read, answers an empty list rather than an error.
 */
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import { getTenantId } from "@/lib/tenant";
import { getTenantSetting } from "@/lib/settings";
import { fetchRecentVideos, parseChannelLink } from "@/lib/youtube-feed";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  const gate = await requireFeature("showGenerateNarrative", { meetingId: (await params).id });
  if (gate) return gate;

  const tenantId = await getTenantId();
  if (!tenantId) return NextResponse.json({ videos: [] });

  try {
    const ref = parseChannelLink(await getTenantSetting("videoRecordingLink", tenantId));
    if (!ref) return NextResponse.json({ videos: [] });
    const videos = await fetchRecentVideos(ref, 3);
    return NextResponse.json({ videos });
  } catch (err) {
    console.error("[/api/meetings/[id]/recent-videos] failed:", err);
    return NextResponse.json({ videos: [] });
  }
}
