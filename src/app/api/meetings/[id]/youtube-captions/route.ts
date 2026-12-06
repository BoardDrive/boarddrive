/**
 * Pre-flight caption check for the AI Minute Maker's YouTube input.
 *
 * A board recording with no captions used to be discovered the expensive way:
 * the dialog accepted the URL, the pipeline started, Supadata answered
 * "transcript-unavailable" minutes later, and the requester learned about it
 * from a failure email. This spends one Supadata credit up front to answer the
 * same question while the dialog is still open.
 *
 * The answer is ADVISORY. Nothing on this path refuses a run — the dialog
 * warns on a "no captions" answer and the requester can generate anyway. That
 * is the lesson of the incident this route caused: it once reported "no
 * captions" for a response it did not understand, and because the dialog
 * treated that as authoritative it closed the YouTube input for every district
 * until someone noticed. A third party's response shape should not be able to
 * take a feature offline.
 *
 * `check: null` — the pre-flight could not reach an answer at all — is the
 * quieter version of the same rule: no warning, straight through.
 *
 * Meeting-scoped for consistency with the generate route this precedes and so
 * it carries the identical gate; it reads no meeting data.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import { requireAiQuota } from "@/lib/ai-quota";
import { parseYoutubeUrl } from "@/lib/youtube-url";
import { checkYoutubeCaptions, SupadataError } from "@/ee";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  const gate = await requireFeature("showGenerateNarrative", { meetingId: (await params).id });
  if (gate) return gate;

  // The check calls a metered third-party API, so it is bounded by the same
  // durable per-district allowance as the generation it screens for.
  const quota = await requireAiQuota();
  if (quota) return quota;

  const body = (await request.json().catch(() => null)) as { url?: unknown } | null;
  const raw = typeof body?.url === "string" ? body.url : "";
  if (!raw.trim()) {
    return NextResponse.json({ error: "YouTube URL is required" }, { status: 400 });
  }
  const parsed = parseYoutubeUrl(raw);
  if (!parsed) {
    return NextResponse.json(
      { error: "URL must be a youtube.com or youtu.be link" },
      { status: 400 }
    );
  }

  try {
    const check = await checkYoutubeCaptions(parsed);
    return NextResponse.json({ check });
  } catch (err) {
    if (err instanceof SupadataError) {
      console.error(`[/api/meetings/[id]/youtube-captions] ${err.code}:`, err.message);
      // A check we cannot complete must not block the run. Everything except a
      // definitively missing video reports "unknown" and lets the requester
      // submit — the pipeline is still there to fail if it has to, which is
      // exactly the behaviour this route improves on, not one it replaces.
      if (err.code === "not-found") {
        return NextResponse.json({ error: err.message }, { status: 404 });
      }
      return NextResponse.json({ check: null, warning: err.message });
    }
    console.error("[/api/meetings/[id]/youtube-captions] failed:", err);
    return NextResponse.json({ check: null, warning: "Could not check this video for captions." });
  }
}
