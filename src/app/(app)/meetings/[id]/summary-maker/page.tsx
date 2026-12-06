import { getAuthUser } from "@/lib/api-auth";
import { redirect } from "next/navigation";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { meetingWithRelations } from "@/lib/db/queries";
import { getTenantSlug } from "@/lib/tenant";
import { featureEnabled } from "@/lib/features-server";
import { splitItemTitle } from "@/lib/pdf/agenda-pdf";
import { countWords } from "@/lib/summary-recommendation";
import SummaryMakerClient, { type SummaryMakerSection } from "./summary-maker-client";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

// AI Summary Maker — review which agenda items have a board summary, generate
// the missing ones in bulk, and edit the results inline. Same gate as the
// per-item generate-summary route: SUPERUSER/ADMIN/PLATFORM_ADMIN + Pro plan +
// tenant-level aiItemSummaryEnabled.
export default async function SummaryMakerPage({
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

  if (!(await featureEnabled("aiItemSummaryEnabled"))) {
    redirect(`${prefix}/dashboard`);
  }

  const { id } = await params;
  const db = await getTenantDb();

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    with: meetingWithRelations(),
  });
  if (!meeting) {
    redirect(`${prefix}/dashboard`);
  }

  // Private items are included — itemSummary feeds the board-only summary PDF
  // and is stripped for non-privileged readers in queries.ts.
  const sections: SummaryMakerSection[] = meeting.sections.map((s) => ({
    id: s.id,
    title: s.title,
    isPrivate: s.isPrivate,
    items: s.items.map((i) => {
      const { letter, body } = splitItemTitle(i.title);
      return {
        id: i.id,
        sectionId: i.sectionId,
        letter,
        title: body,
        isPrivate: i.isPrivate,
        recommendedActionType: i.recommendedActionType,
        attachmentCount: i.attachments.length,
        // Counts, not text: the client only needs them to apply the
        // recommendation rule, and the Private note stays on the server.
        descriptionWords: countWords(i.description),
        privateNoteWords: countWords(i.aiSummary),
        itemSummary: i.itemSummary ?? "",
        itemSummaryAt: i.itemSummaryAt ? i.itemSummaryAt.toISOString() : null,
      };
    }),
  }));

  return (
    <SummaryMakerClient
      meetingId={meeting.id}
      meetingTitle={meeting.title}
      meetingDate={meeting.date}
      prefix={prefix}
      sections={sections}
    />
  );
}
