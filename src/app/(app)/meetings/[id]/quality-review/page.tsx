import { getAuthUser } from "@/lib/api-auth";
import { AI_REVIEW_ROLES } from "@/lib/permissions";
import { redirect } from "next/navigation";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, meetingFeedback } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { getTenantSlug, getTenantId } from "@/lib/tenant";
import { featureEnabled } from "@/lib/features-server";
import QualityReviewPrintView, {
  type FeedbackResponse,
} from "./print-view";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

// Standalone "open in new window" view of the AI Quality Review modal.
// Same auth gate as the modal: SUPERUSER/PLATFORM_ADMIN + Pro plan
// + tenant-level aiMeetingFeedbackEnabled. NavBar / MobileHeader are
// hidden for `/quality-review` paths so the user gets content only.
export default async function QualityReviewPrintPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  // getAuthUser(), not the session role: the JWT's role claim is refreshed
  // only every ROLE_REFRESH_TTL_MS, so gating on it would leave this page open
  // to someone demoted or removed up to an hour ago. This resolves the user's
  // row in the tenant database on every render.
  const role = (await getAuthUser())?.role ?? "PUBLIC";
  if (!(AI_REVIEW_ROLES as readonly string[]).includes(role)) {
    redirect("/login");
  }

  const tenantId = await getTenantId().catch(() => null);
  if (!tenantId) {
    redirect("/login");
  }

  if (!(await featureEnabled("aiMeetingFeedbackEnabled", { meetingId: (await params).id }))) {
    redirect("/dashboard");
  }

  const { id } = await params;

  const tenantSlug = await getTenantSlug();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";

  const db = await getTenantDb(tenantId);
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: { id: true, title: true, date: true },
  });
  if (!meeting) {
    redirect(`${prefix}/dashboard`);
  }

  const feedback = await db.query.meetingFeedback.findFirst({
    where: eq(meetingFeedback.meetingId, id),
  });

  const data: FeedbackResponse | null = feedback
    ? {
        meetingId: feedback.meetingId,
        content: feedback.content as FeedbackResponse["content"],
        model: feedback.model,
        generatedAt: feedback.generatedAt.toISOString(),
      }
    : null;

  return (
    <QualityReviewPrintView
      meetingTitle={meeting.title}
      meetingDate={meeting.date}
      data={data}
    />
  );
}
