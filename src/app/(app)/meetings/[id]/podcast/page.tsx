import { getAuthUser } from "@/lib/api-auth";
import { redirect } from "next/navigation";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, jobs } from "@/lib/db/schema";
import { eq, and, desc } from "drizzle-orm";
import { getTenantSlug } from "@/lib/tenant";
import { featureEnabled } from "@/lib/features-server";
import { parsePodcastScript, type PodcastJob } from "@/lib/podcast-types";
import PodcastClient from "./podcast-client";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

// AI Podcast Maker — generate, review, and edit the two-host pre-meeting
// briefing script. Same gate as the API route: SUPERUSER/ADMIN/PLATFORM_ADMIN
// + Pro plan + tenant-level aiPodcastEnabled.
export default async function PodcastPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  // getAuthUser(), not the session role: the JWT's role claim is refreshed
  // only every ROLE_REFRESH_TTL_MS, so gating on it would leave this page open
  // to someone demoted or removed up to an hour ago. This resolves the user's
  // row in the tenant database on every render.
  const role = (await getAuthUser())?.role ?? "PUBLIC";
  if (!["PLATFORM_ADMIN", "SUPERUSER", "ADMIN"].includes(role)) {
    redirect("/login");
  }

  const tenantSlug = await getTenantSlug();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";

  if (!(await featureEnabled("aiPodcastEnabled"))) {
    redirect(`${prefix}/dashboard`);
  }

  const { id } = await params;
  const db = await getTenantDb();

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: {
      id: true,
      title: true,
      date: true,
      type: true,
      podcastScript: true,
      podcastAudioDriveId: true,
    },
  });
  if (!meeting) {
    redirect(`${prefix}/dashboard`);
  }

  // Latest generation job per step — lets the client resume showing progress
  // (and polling) if a previous generation was still running when this page
  // is (re)loaded, e.g. after the tab was closed and reopened.
  const [scriptJobRow, audioJobRow] = await Promise.all([
    db.query.jobs.findFirst({
      where: and(eq(jobs.meetingId, id), eq(jobs.type, "PODCAST"), eq(jobs.step, "script")),
      orderBy: [desc(jobs.createdAt)],
      columns: { id: true, status: true, errorMessage: true },
    }),
    db.query.jobs.findFirst({
      where: and(eq(jobs.meetingId, id), eq(jobs.type, "PODCAST"), eq(jobs.step, "audio")),
      orderBy: [desc(jobs.createdAt)],
      columns: { id: true, status: true, errorMessage: true },
    }),
  ]);
  const initialScriptJob: PodcastJob | null = scriptJobRow
    ? { id: scriptJobRow.id, status: scriptJobRow.status, errorMessage: scriptJobRow.errorMessage }
    : null;
  const initialAudioJob: PodcastJob | null = audioJobRow
    ? { id: audioJobRow.id, status: audioJobRow.status, errorMessage: audioJobRow.errorMessage }
    : null;

  return (
    <PodcastClient
      meetingId={meeting.id}
      meetingTitle={meeting.title}
      meetingDate={meeting.date}
      prefix={prefix}
      initialScript={parsePodcastScript(meeting.podcastScript)}
      initialHasAudio={Boolean(meeting.podcastAudioDriveId)}
      initialScriptJob={initialScriptJob}
      initialAudioJob={initialAudioJob}
    />
  );
}
