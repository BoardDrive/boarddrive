import Link from "next/link";
import { getMeetingForViewerInitial, getPublicArchiveMode } from "@/lib/db/queries";
import { getAuthUser } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { minutes as minutesTable } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { getTenantId, getTenantSlug } from "@/lib/tenant";
import { getTenantSetting } from "@/lib/settings";
import { DOCACCESS_SETTING_KEY, docAccessSettingEnabled } from "@/lib/docaccess";
import { VIEWER_FONT_SETTING_KEY, resolveViewerFont, type ViewerFontId } from "@/lib/viewer-font";
import { Meeting } from "@/lib/types";
import AgendaViewerClient from "./agenda-viewer-client";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export default async function AgendaViewerPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [user, tenantSlug] = await Promise.all([getAuthUser(), getTenantSlug()]);
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  // getAuthUser(), not the session: this identity decides whether the
  // archive-mode gate below applies and which sections are filtered in. The
  // JWT keeps a tenantId and a role for the full 45-day session lifetime, so a
  // revoked account would still read as "signed in" here and skip the gate
  // entirely. getAuthUser() re-reads the row from the tenant database and
  // returns null once membership is gone, which puts them back on the public
  // path where the archive mode applies.

  // Everything below that does not depend on another answer starts at once:
  // the hide check, the meeting, the minutes probe and the viewer font used to
  // run one after another, each a round trip on a cold tenant database. The
  // meeting lookup starts before the hide check settles; for an anonymous
  // visitor to a hidden district its result is simply discarded unrendered,
  // and getMeetingForViewerInitial applies its own access rules regardless.
  // This page is Public Portal content: an anonymous visitor reaches it only
  // in "full" mode. Under "pdf" the archive offers the agenda PDF instead, so
  // here the meeting is as absent as under "hidden".
  const hideFromPublicP = getPublicArchiveMode(id)
    .then((mode) => mode !== "full")
    .catch((err) => {
      console.error("[/meetings/[id]] archive mode check failed, hiding:", err);
      return true;
    });

  const initialP = getMeetingForViewerInitial(id, user).catch((err) => {
    // Fall through to the "Meeting not found" branch below. This used to
    // substitute demo fixtures, which meant a lookup failure — most often a
    // missing tenant context — served fabricated agenda content to public
    // visitors instead of admitting it had nothing.
    console.error("[/meetings/[id]] meeting lookup failed:", err);
    return null;
  });

  // Does this meeting have minutes? Drives the "Generate AI Minute Maker" link,
  // which opens minutes-review — a page that redirects every role but these two
  // straight back here. Asked only for them: for anyone else the link was a
  // dead button, and it told the public that minutes (possibly unapproved) were
  // in progress. Keyed on the route id, which is what the meeting lookup
  // matches on, so it can run alongside it; it is only used once that lookup
  // has found the meeting.
  const hasMinutesP =
    user && (user.role === "SUPERUSER" || user.role === "PLATFORM_ADMIN")
      ? getTenantDb()
          .then((db) =>
            db.query.minutes.findFirst({
              where: eq(minutesTable.meetingId, id),
              columns: { id: true, content: true },
            })
          )
          .then((minutesRecord) => !!minutesRecord && minutesRecord.content.length > 0)
          // DB may not be available (mock data fallback), default to false
          .catch(() => false)
      : Promise.resolve(false);

  const tenantIdP = getTenantId().catch(() => null);

  // Falls back to the default on any failure: a font is never worth an error page.
  const viewerFontP: Promise<ViewerFontId> = tenantIdP
    .then(async (tenantId) =>
      resolveViewerFont(tenantId ? await getTenantSetting(VIEWER_FONT_SETTING_KEY, tenantId) : null)
    )
    .catch((err) => {
      console.error("[/meetings/[id]] viewer font read failed, using default:", err);
      return resolveViewerFont(null);
    });

  // DocAccess fetches documents anonymously, so it has nothing to offer a
  // district whose agendas are behind sign-in. The client narrows this further
  // to readers who cannot see private content — see src/lib/docaccess.ts.
  const docAccessEnabledP = Promise.all([hideFromPublicP, tenantIdP])
    .then(async ([hidden, tenantId]) =>
      !hidden &&
      !!tenantId &&
      docAccessSettingEnabled(await getTenantSetting(DOCACCESS_SETTING_KEY, tenantId))
    )
    .catch((err) => {
      console.error("[/meetings/[id]] docAccessEnabled read failed, leaving off:", err);
      return false;
    });

  // getPublicArchiveMode() throws when there is no tenant context; treat that as
  // hidden rather than surfacing a stack trace on a public page — we cannot
  // confirm the meeting is meant to be visible, so we don't show it. Computed
  // for every viewer (not just unauthenticated ones) because a signed-in board
  // member also needs to know whether the district's agendas are public at
  // all, to decide whether the Board view / Public view switch makes sense.
  const hideFromPublic = await hideFromPublicP;

  // Block unauthenticated access if district has hidden meetings from public.
  if (!user) {
    if (hideFromPublic) {
      const backHref = `${prefix}/archive`;
      return (
        <div className="max-w-5xl mx-auto px-6 py-10">
          <p style={{ color: "var(--text-muted)", fontSize: "1.125rem" }}>Meeting not found.</p>
          <Link href={backHref} className="mt-2 inline-block" style={{ color: "var(--primary-500)", fontSize: "1rem" }}>
            &larr; Back to Meetings
          </Link>
        </div>
      );
    }
  }

  const [initial, hasMinutes, docAccessEnabled, viewerFont] = await Promise.all([
    initialP,
    hasMinutesP,
    docAccessEnabledP,
    viewerFontP,
  ]);
  const meeting: Meeting | null = initial?.meeting ?? null;
  const initialLoadedSectionId = initial?.initialLoadedSectionId ?? null;

  if (!meeting) {
    const backHref = user ? `${prefix}/dashboard` : `${prefix}/archive`;
    return (
      <div className="max-w-5xl mx-auto px-6 py-10">
        <p style={{ color: "var(--text-muted)", fontSize: "1.125rem" }}>Meeting not found.</p>
        <Link href={backHref} className="mt-2 inline-block" style={{ color: "var(--primary-500)", fontSize: "1rem" }}>
          &larr; Back to Meetings
        </Link>
      </div>
    );
  }

  return (
    <AgendaViewerClient
      meeting={meeting}
      initialLoadedSectionId={initialLoadedSectionId}
      hasMinutes={hasMinutes}
      publicAgendaEnabled={!hideFromPublic}
      docAccessEnabled={docAccessEnabled}
      viewerFont={viewerFont}
    />
  );
}
