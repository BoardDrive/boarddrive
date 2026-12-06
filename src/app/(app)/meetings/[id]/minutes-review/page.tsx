import Link from "next/link";
import { redirect } from "next/navigation";
import { getMeetingForMinutes, type MinutesMeeting } from "@/lib/db/queries";
import { getAuthUser } from "@/lib/api-auth";
import { getTenantSlug, getTenantId, getTenantPlan } from "@/lib/tenant";
import { getToolsVisibilityConfig } from "@/lib/tools-config";
import {
  forgetTenantSettings,
  getMinutesFinishIn,
  getMinutesSeedFromAgenda,
} from "@/lib/settings";
import { getTenantDb } from "@/lib/db/tenant-db";
import { loadMinutesGoogleDocPageState } from "@/lib/minutes/google-doc-page-state";
import type { MinutesGoogleDocExport } from "@/lib/minutes/google-doc-export";
import { NO_MEETING_FOLDER_TARGETS, type MinutesGoogleDocTargets } from "@/lib/minutes/google-doc-target";
import { loadMinutesFinalized } from "@/lib/minutes/finalized-server";
import { loadMinutesLetterhead } from "@/lib/minutes/docx-args";
import type { MinutesFinalizedDoc, MinutesLetterhead } from "@/lib/minutes/finalized-doc";
import { DEFAULT_MINUTES_HEADER_SIZE, type MinutesHeaderDisplay } from "@/lib/minutes/header-image";
import { loadMinutesHeaderDisplay } from "@/lib/pdf/logo";
import type { MinutesFinishIn } from "@/lib/minutes/finish-in";
import { Role } from "@/lib/types";
import MinutesEditorSwitch from "./minutes-editor-switch";
import { stripHtml } from "@/lib/minutes-motion";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

const ALLOWED_ROLES: Role[] = ["PLATFORM_ADMIN", "SUPERUSER"];

const DEFAULT_HEADER: MinutesHeaderDisplay = { image: null, layout: "left", size: DEFAULT_MINUTES_HEADER_SIZE };

export default async function MinutesReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  /**
   * `?view=cards` / `?view=forms` opens in that editor for this visit without
   * disturbing the remembered choice. `?classic=1` is the link the beta used
   * before the toggle existed and still means the form editor.
   */
  searchParams: Promise<{ view?: string; classic?: string }>;
}) {
  const { id } = await params;
  const { view, classic } = await searchParams;
  const [user, tenantSlug] = await Promise.all([getAuthUser(), getTenantSlug()]);
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  // getAuthUser(), not the session role: the JWT's role claim is refreshed
  // only every ROLE_REFRESH_TTL_MS, so gating on it would leave this page open
  // to someone demoted or removed up to an hour ago. This resolves the user's
  // row in the tenant database on every render.

  if (!user || !ALLOWED_ROLES.includes(user.role)) {
    redirect(`${prefix}/meetings/${id}`);
  }

  // Read the district's settings fresh. The editor re-renders from here when
  // one changes (Customize Minutes, or Settings in another tab), and a cached
  // value would hand it back the setting it had before the save.
  const settingsTenantId = await getTenantId().catch(() => null);
  if (settingsTenantId) forgetTenantSettings(settingsTenantId);

  // Everything below depends only on the user, so it is read in one round
  // rather than four in a row. The extras are discarded if the meeting turns
  // out not to exist or not to be visible to this user.
  const tenantId = settingsTenantId;
  const [meetingResult, aiMinutesReviewEnabled, seedFromAgenda, exportState] = await Promise.all([
    getMeetingForMinutes(id, user).catch(() => null),
    // Whether this district may check a draft against its AI Minutes at all.
    // The editor additionally hides the control when no AI run exists — there
    // is then nothing to compare against — but that is a per-meeting answer the
    // client already has, and this is the district one.
    getTenantPlan()
      .catch(() => "DEFAULT" as const)
      .then((plan) => getToolsVisibilityConfig(tenantId, plan, user.email, id))
      .then((tools) => tools.aiMinutesReviewEnabled)
      .catch((err) => {
        console.error("[meetings/[id]/minutes-review] tools resolve failed:", err);
        return false;
      }),
    getMinutesSeedFromAgenda(tenantId).catch(() => false),
    // Google Doc export is resolved on the server so the client does not block
    // first paint on that round trip. Finalize is the in-app alternative — the
    // district's choice, any document already finalized, and the header it is
    // drawn under.
    getTenantDb()
      .then((db) =>
        Promise.all([
          loadMinutesGoogleDocPageState(db, id, user.id, user.email ?? null, tenantId),
          getMinutesFinishIn(tenantId).catch(() => "app" as const),
          loadMinutesFinalized(db, id),
          loadMinutesLetterhead(db, id),
          loadMinutesHeaderDisplay(tenantId).catch(() => DEFAULT_HEADER),
        ]),
      )
      .catch((err) => {
        console.error("[meetings/[id]/minutes-review] export state resolve failed:", err);
        return null;
      }),
  ]);

  let meeting: MinutesMeeting | null = meetingResult;
  if (!meeting) {
    return (
      <div className="max-w-3xl mx-auto px-6 py-10">
        <p className="text-base text-text-muted">Meeting not found.</p>
        <Link href={`${prefix}/dashboard`} className="mt-2 inline-block text-base text-primary-700 hover:underline">
          &larr; Back to Meetings
        </Link>
      </div>
    );
  }

  // A district may start minutes empty instead of from the agenda. Every
  // minutes editor seeds an untouched notes field from `description` and an
  // untouched motion field from the proposed motion (`motion` on a section,
  // `recommendedAction` on an item), so blanking them here is the switch —
  // written minutes are unaffected. The proposed motion also decides whether
  // a motion + vote tracker is drawn at all, so `hasAgendaMotion` carries
  // that answer past the blanking.
  if (!seedFromAgenda) {
    meeting = {
      ...meeting,
      sections: meeting.sections.map((s) => ({
        ...s,
        description: "",
        motion: "",
        // Not hasRealContent: that lives in a "use client" module.
        hasAgendaMotion: stripHtml(s.motion ?? "").trim().length > 0,
        items: s.items.map((i) => ({
          ...i,
          description: "",
          recommendedAction: "",
          hasAgendaMotion: (i.recommendedAction ?? "").trim().length > 0,
        })),
      })),
    };
  }

  const [state, finishIn, finalized, letterhead, header]: [
    { export: MinutesGoogleDocExport | null; targets: MinutesGoogleDocTargets },
    MinutesFinishIn,
    MinutesFinalizedDoc | null,
    MinutesLetterhead | null,
    MinutesHeaderDisplay,
  ] = exportState ?? [{ export: null, targets: NO_MEETING_FOLDER_TARGETS }, "app", null, null, DEFAULT_HEADER];
  const googleDoc = state.export;
  const googleDocDestination = state.targets;

  return (
    <MinutesEditorSwitch
      meeting={meeting}
      prefix={prefix}
      aiMinutesReviewEnabled={aiMinutesReviewEnabled}
      viewOverride={classic === "1" ? "forms" : view ?? null}
      initialGoogleDoc={googleDoc}
      initialGoogleDocDestination={googleDocDestination}
      finishIn={finishIn}
      initialFinalized={finalized}
      letterhead={letterhead}
      header={header}
    />
  );
}
