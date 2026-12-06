import type { Meeting, Section } from "@/lib/types";
import { HTML_PASTE_MIME } from "@/lib/types";
import type {
  FeedbackAck,
  FeedbackFinding,
  FeedbackResponse,
  FeedbackSeverity,
} from "@/lib/ai-review-types";
import type { ToolsVisibilityConfig } from "@/lib/tools-config";
import { isNoticeFrozen } from "@/lib/notice-freeze";
import { EMPTY_GUIDE_SNAPSHOT, type MeetingGuideSnapshot } from "@/lib/meeting-guide/steps";
import { demoAvatarUrl } from "./avatars";
import { DEMO_MEMBERS } from "./seed";
import { getDemoAttachmentPdf } from "./documents";
import {
  DemoNotFound,
  copyItem,
  createAttachment,
  createItem,
  createMeeting,
  createSection,
  cloneMeeting,
  deleteAttachment,
  deleteItem,
  deleteMeeting,
  deleteSection,
  findItemAnywhere,
  findAttachmentAnywhere,
  findMeeting,
  getDemoState,
  isDemoTourCompleted,
  markDemoTourCompleted,
  reorderSections,
  sortedMeeting,
  updateAttachment,
  updateItem,
  updateMeeting,
  updateSection,
} from "./store";

/**
 * The demo's answer to every `/demo/api/...` call the editor makes.
 *
 * This is not a mock server: it is the demo's data layer, and it is the ONLY
 * implementation of the agenda's write semantics that the demo has. Where a
 * rule belongs to the agenda rather than to the database — a private section
 * carrying its items, an item inheriting its section's privacy, the notice
 * freeze — it is applied here or in ./store.ts so the demo behaves the way the
 * product does. Everything else answers a shape the editor already knows how
 * to render.
 *
 * Endpoints that need a server (AI, PDFs, file storage, publishing to a public
 * URL) are refused with `demo-locked`, which the shim turns into the signup
 * prompt. Refusing is deliberate: a demo that pretends to publish an agenda
 * has told the visitor something untrue about the product.
 */

export interface DemoResponse {
  status: number;
  body: unknown;
  /** When set, the shim returns these bytes instead of JSON-encoding `body`. */
  raw?: { bytes: Uint8Array; contentType: string; filename?: string };
}

/** Endpoints the demo refuses, and the words shown when a visitor hits one. */
export interface DemoLock {
  feature: string;
}

const LOCK_CODE = "demo-locked";

function locked(feature: string): DemoResponse {
  return {
    status: 403,
    body: {
      error: `${feature} needs an account. Sign up free to use it.`,
      code: LOCK_CODE,
      upgradeUrl: "/signup",
      feature,
    },
  };
}

export function isDemoLock(body: unknown): body is { code: string; feature: string } {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as { code?: unknown }).code === LOCK_CODE
  );
}

const ok = (data: unknown): DemoResponse => ({ status: 200, body: { data } });
const raw = (body: unknown): DemoResponse => ({ status: 200, body });
const notFound = (message: string): DemoResponse => ({
  status: 404,
  body: { error: message },
});

/* ------------------------------------------------------------------ */
/*  Path matching                                                      */
/* ------------------------------------------------------------------ */

/**
 * Matches `path` against a pattern whose `:name` segments capture.
 * Returns the captures, or null when the shapes differ.
 */
function match(
  segments: string[],
  pattern: string,
): Record<string, string> | null {
  const want = pattern.split("/").filter(Boolean);
  if (want.length !== segments.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    const p = want[i];
    if (p.startsWith(":")) params[p.slice(1)] = decodeURIComponent(segments[i]);
    else if (p !== segments[i]) return null;
  }
  return params;
}

/* ------------------------------------------------------------------ */
/*  Config the editor hydrates from                                    */
/* ------------------------------------------------------------------ */

/**
 * Every Tools-menu flag on, so the menu renders its full set — and every one
 * of those tools is drawn disabled with a Pro badge, because the demo's
 * RoleProvider reports `isProEnabled: false`. That is the existing `locked`
 * path in meeting-tools-menu.tsx, not a demo-specific one: a visitor sees the
 * real menu with the real upsell rather than a menu with holes in it.
 */
export function demoToolsConfig(): ToolsVisibilityConfig {
  return {
    aiEnabled: true,
    aiItemSummaryEnabled: true,
    aiTargetedReviewEnabled: true,
    aiMeetingFeedbackEnabled: true,
    // Off: it draws a drawer on the minutes editor, which the demo has no
    // screen for.
    aiMinutesReviewEnabled: false,
    aiPodcastEnabled: true,
    aiReviewWritingEnabled: true,
    showMoveToReview: true,
    showGenerateNarrative: true,
    showMotionTracking: true,
    showSummary: true,
    helpAssistantEnabled: false,
    aiConsentActionEnabled: true,
    commandBarEnabled: false,
    // Places a real phone call; the demo has no dashboard tile to draw it on
    // and no account to call.
    aiPhoneBriefingEnabled: false,
    // Reads a stored file's pages on the server; the demo has no files.
    aiDocumentChatEnabled: false,
  };
}

/** The `/api/config/public` payload, as the demo answers it. */
function demoPublicConfig() {
  return {
    googlePickerApiKey: null,
    googleAppId: null,
    googleDriveConfigured: true,
    tenantId: null,
    fileWritesTo: "hosted" as const,
    // The demo has no place to put bytes, but it draws the upload and Drive
    // buttons anyway: pressing one raises the demo notice up front, rather than
    // after the visitor has chosen a file (see file-upload.tsx).
    hostedStorageConfigured: true,
    deploymentMode: "multi-tenant" as const,
    proEnabled: false,
    // Seeded files already have descriptions and summaries. The viewer reads
    // this flag to draw the per-file summary button; generating a new one is
    // still demo-locked (no model).
    aiAttachmentSummaryEnabled: true,
    ...demoToolsConfig(),
    features: {
      // No minutes screen or magic-link minting in the demo — keep those
      // controls off so the immersive viewer stays an agenda read, not a
      // signup prompt for every sidebar button.
      // Not a registry key: the agenda viewer reads it only so the demo can
      // switch Minutes Mode off (see agenda-viewer-client.tsx).
      minutesMode: { enabled: false, locked: false },
      magicLinkInvitesEnabled: { enabled: false, locked: false },
      // Summaries are already on the seeded files. Generate would call a
      // model, so the editor's button stays off rather than opening signup.
      aiAttachmentSummaryEnabled: { enabled: false, locked: false },
      // The buttons are drawn; pressing one raises the demo notice.
      driveUploadsEnabled: { enabled: true, locked: false },
      // Uploads are demo-locked, so there is no file to describe or rename.
      aiFileDescriptionEnabled: { enabled: false, locked: false },
      aiFileRenameEnabled: { enabled: false, locked: false },
    },
    attachmentConsentMode: "off",
  };
}

/* ------------------------------------------------------------------ */
/*  Editor hydration payloads                                          */
/* ------------------------------------------------------------------ */

function editData(meetingId: string): DemoResponse {
  const meeting = sortedMeeting(findMeeting(meetingId));
  return ok({ meeting, toolsConfig: demoToolsConfig(), qualityReviewAvailable: true });
}

function itemEditData(meetingId: string, itemId: string): DemoResponse {
  const meeting = sortedMeeting(findMeeting(meetingId));
  const { section, item } = findItemAnywhere(meetingId, itemId);
  const structureFrozen = isNoticeFrozen(meeting.status);
  const tools = demoToolsConfig();

  return ok({
    meetingId: meeting.id,
    meetingTitle: meeting.title,
    meetingDate: meeting.date,
    meetingTime: meeting.time ?? "",
    meetingStatus: meeting.status,
    sectionId: section.id,
    sectionIsPrivate: section.isPrivate,
    sections: meeting.sections.map((s: Section) => ({ id: s.id, title: s.title })),
    quickNavSections: meeting.sections.map((s: Section) => ({
      id: s.id,
      title: s.title,
      isPrivate: s.isPrivate,
      canAddItem: !structureFrozen,
      items: s.items.map((i) => ({ id: i.id, title: i.title })),
    })),
    // The tab is offered and opens a canned sample review (sampleReview);
    // running a fresh one is a model call and stays locked.
    qualityReviewAvailable: true,
    item,
    createdByName: "Dana Whitfield",
    createdByImage: demoAvatarUrl("demo-user"),
    aiItemSummaryEnabled: tools.aiItemSummaryEnabled,
    aiTargetedReviewEnabled: tools.aiTargetedReviewEnabled,
    aiReviewWritingEnabled: tools.aiReviewWritingEnabled,
    // Drawn so the visitor can see where files and Drive picks go; pressing
    // either raises the demo notice before anything is chosen (see
    // file-upload.tsx and drive-picker-upload.tsx).
    googleDriveConfigured: true,
    drivePickerConfig: { pickerApiKey: "demo", appId: "demo" },
    tenantId: null,
    fileWritesTo: "hosted" as const,
    hostedStorageConfigured: true,
    driveUploadsEnabled: true,
  });
}

/**
 * The Meeting Guide's check marks, read from the visitor's own copy the same
 * way GET /api/meeting-guide reads a district's. Nothing here can be
 * published, reviewed or minuted, so those steps stay open — their Show me
 * still points at the control.
 */
function meetingGuideSnapshot(requested: string | null): MeetingGuideSnapshot {
  const { meetings } = getDemoState();
  const meeting =
    meetings.find((m) => m.id === requested) ?? meetings[meetings.length - 1] ?? null;
  if (!meeting) return EMPTY_GUIDE_SNAPSHOT;
  const items = sortedMeeting(meeting).sections.flatMap((s) => s.items);
  return {
    ...EMPTY_GUIDE_SNAPSHOT,
    meetingId: meeting.id,
    meetingDate: meeting.date,
    firstItemId: items[0]?.id ?? null,
    itemCount: items.length,
    itemWithDetails: items.some(
      (i) => (i.description ?? "").trim() !== "" || (i.recommendedAction ?? "").trim() !== ""
    ),
    attachmentCount: items.reduce((n, i) => n + (i.attachments?.length ?? 0), 0),
    itemReady: items.some((i) => i.status === "READY_TO_PUBLISH"),
    published: meeting.status === "PUBLISHED",
  };
}

/**
 * The Quality Review rail tab's content: a fixed sample, written against the
 * visitor's own agenda so each finding points at a real item (the panel links
 * from a finding to its item). It is not a model's output and says so in its
 * summary; running a new review is locked. Acknowledgements are kept for the
 * visit only, like everything else the demo holds outside localStorage state.
 */
const demoReviewAcks = new Map<string, FeedbackAck[]>();

function sampleReview(meetingId: string): FeedbackResponse {
  const meeting = sortedMeeting(findMeeting(meetingId));
  const items = meeting.sections.flatMap((s) => s.items.map((i) => ({ section: s, item: i })));
  const pick = (n: number) => items[Math.min(n, items.length - 1)];
  const findings: FeedbackFinding[] = [];
  if (items.length > 0) {
    const a = pick(1);
    findings.push({
      id: "demo-f1",
      severity: "warning",
      category: "motion_missing",
      scope: { sectionId: a.section.id, itemId: a.item.id },
      title: "No recommended action",
      detail:
        "Items that ask the board to decide something read best with the motion spelled out, so members know what a yes vote does.",
      suggestedFix: "Add a recommended action such as \u201CMove to approve …\u201D.",
    });
    const b = pick(2);
    findings.push({
      id: "demo-f2",
      severity: "suggestion",
      category: "clarity",
      scope: { sectionId: b.section.id, itemId: b.item.id },
      title: "Description could say more",
      detail: "A sentence on why this is coming to the board now would help members who were not at the last meeting.",
    });
    const c = pick(0);
    findings.push({
      id: "demo-f3",
      severity: "suggestion",
      category: "follow_up",
      scope: { sectionId: c.section.id, itemId: c.item.id },
      title: "Name an owner for follow-up",
      detail: "If this leads to a task, naming who takes it keeps it from getting lost between meetings.",
    });
  }
  return {
    meetingId,
    content: {
      summary:
        "Sample review. This agenda is in good shape: the structure is clear and most items are complete. " +
        "A few items would read better with a stated motion or a short rationale. " +
        "Create a free account to run a real review on your own agendas.",
      findings,
    },
    acks: demoReviewAcks.get(meetingId) ?? [],
    model: null,
    generatedAt: new Date().toISOString(),
    meeting: { date: meeting.date, time: meeting.time ?? "", location: meeting.location ?? "" },
  };
}

function meetingSummaries(statuses: Meeting["status"][]) {
  return getDemoState()
    .meetings.filter((m) => statuses.includes(m.status))
    .map((m) => ({
      id: m.id,
      title: m.title,
      type: m.type,
      date: m.date,
      status: m.status,
    }));
}

/* ------------------------------------------------------------------ */
/*  The route table                                                    */
/* ------------------------------------------------------------------ */

/**
 * @param path  The part after `/demo/api/`, query string already stripped.
 * @param query The stripped query string, for the few reads keyed on one.
 * @returns the response, or `null` when nothing here claims the path — the
 *   shim turns that into a 404 rather than letting it reach the network.
 */
export function handleDemoRequest(
  method: string,
  path: string,
  body: Record<string, unknown> | null,
  query: URLSearchParams = new URLSearchParams(),
): DemoResponse | null {
  const segments = path.split("/").filter(Boolean);
  const m = (pattern: string) => match(segments, pattern);
  const verb = method.toUpperCase();
  let p: Record<string, string> | null;

  try {
    /* -------- config and roster -------- */

    if (m("config/public") && verb === "GET") return raw(demoPublicConfig());

    if (m("tenant/members") && verb === "GET") {
      return raw({ data: DEMO_MEMBERS.map((m) => ({ ...m })) });
    }
    if (m("members/board") && verb === "GET") {
      return raw({ members: DEMO_MEMBERS });
    }

    // The guided-tour recorder, kept in the visitor's own copy so each tour
    // plays once (until Start over) instead of on every visit to the page.
    if (m("tours")) {
      if (verb === "GET") {
        const tourId = query.get("tourId");
        return raw({ completed: tourId ? isDemoTourCompleted(tourId) : false });
      }
      if (verb === "POST") {
        const id = requireBody(body).tourId;
        if (typeof id === "string" && id.length > 0) markDemoTourCompleted(id);
        return raw({ ok: true });
      }
    }

    if (m("meeting-guide") && verb === "GET") {
      return raw({ data: meetingGuideSnapshot(query.get("meetingId")) });
    }

    // Help-video progress. A demo visitor has no account to earn a gift card
    // on and nothing to record against, so every answer is "nothing watched,
    // no program" — the help page then shows no ticks and no progress bar.
    if ((m("help/videos/progress") && verb === "GET") || (m("help/videos/:key") && verb === "POST")) {
      return ok({ watchedKeys: [], totalVideos: 0, reward: null });
    }
    if (m("admin/help-rewards/participants")) {
      return locked("Help video gift cards");
    }

    /* -------- hydration -------- */

    if ((p = m("meetings/:id/edit-data")) && verb === "GET") {
      return editData(p.id);
    }
    if ((p = m("meetings/:id/feedback")) && verb === "GET") {
      return ok(sampleReview(p.id));
    }
    if ((p = m("meetings/:id/feedback")) && verb === "PATCH") {
      // Ack or un-ack a finding of the sample, kept for this visit only.
      const b = requireBody(body);
      const key = typeof b.key === "string" ? b.key : "";
      if (!key) return { status: 400, body: { error: "Missing finding" } };
      const prev = (demoReviewAcks.get(p.id) ?? []).filter((a) => a.key !== key);
      const action = b.action;
      const next =
        action === "restore"
          ? prev
          : [
              ...prev,
              {
                key,
                title: String(b.title ?? ""),
                severity: (b.severity as FeedbackSeverity) ?? "suggestion",
                acknowledgedAt: new Date().toISOString(),
                resolution: action === "fixed" ? ("fixed" as const) : ("ignored" as const),
              },
            ];
      demoReviewAcks.set(p.id, next);
      return raw({ acks: next });
    }
    if (m("meetings/:id/feedback")) return locked("AI reviews");
    if (m("meetings/:id/feedback/recheck")) return locked("AI reviews");
    if (m("meetings/:id/items/:itemId/apply-ai-fix")) return locked("AI fixes");
    if ((p = m("meetings/:id/items/:itemId/edit-data")) && verb === "GET") {
      return itemEditData(p.id, p.itemId);
    }

    /* -------- meetings -------- */

    if (m("meetings") && verb === "POST") {
      return ok(createMeeting(requireBody(body)));
    }
    if (m("meetings/clone-sources") && verb === "GET") {
      return ok(meetingSummaries(["DRAFT", "PUBLISHED"]));
    }
    if (m("meetings/move-targets") && verb === "GET") {
      return ok(meetingSummaries(["DRAFT", "REVIEW"]));
    }
    if ((p = m("meetings/:id"))) {
      if (verb === "GET") return ok(sortedMeeting(findMeeting(p.id)));
      if (verb === "PUT") return ok(updateMeeting(p.id, requireBody(body)));
      if (verb === "DELETE") return ok(deleteMeeting(p.id));
    }
    if ((p = m("meetings/:id/clone")) && verb === "POST") {
      return ok(cloneMeeting(p.id, requireBody(body)));
    }
    if ((p = m("meetings/:id/apply-template")) && verb === "POST") {
      // The demo ships no templates. Answering "nothing applied" is honest and
      // the editor already renders that case.
      return ok({ sectionsCreated: 0, itemsCreated: 0 });
    }

    // Publishing puts an agenda on a public URL and writes a PDF. Both need an
    // account, so the freeze it would trigger is not demonstrated here either.
    // The publish checklist asks before it draws; the privacy check is a beta
    // that reads uploaded files, and the demo has none to read.
    if (m("meetings/:id/privacy-flags") && verb === "GET") {
      return raw({ enabled: false, flags: [], unchecked: 0 });
    }
    if (m("meetings/:id/publish") && verb === "POST") return locked("Publishing");
    if (m("meetings/:id/unpublish") && verb === "POST") return locked("Publishing");

    if ((p = m("meetings/:id/move-to-draft")) && verb === "POST") {
      return ok(updateMeeting(p.id, { status: "DRAFT" }));
    }
    if ((p = m("meetings/:id/move-to-review")) && verb === "POST") {
      return ok(updateMeeting(p.id, { status: "REVIEW" }));
    }

    /* -------- sections -------- */

    if ((p = m("meetings/:id/sections")) && verb === "POST") {
      return ok(createSection(p.id, requireBody(body)));
    }
    if ((p = m("meetings/:id/sections/reorder")) && verb === "PUT") {
      const order = (requireBody(body).order ?? []) as {
        id: string;
        sortOrder: number;
        title?: string;
        items?: { id: string; sortOrder?: number; title?: string }[];
      }[];
      reorderSections(p.id, order);
      return ok({ success: true });
    }
    if ((p = m("meetings/:id/sections/:sectionId"))) {
      if (verb === "PUT") {
        return ok(updateSection(p.id, p.sectionId, requireBody(body)));
      }
      if (verb === "DELETE") return ok(deleteSection(p.id, p.sectionId));
    }
    if (m("meetings/:id/sections/:sectionId/generate-consent-action")) {
      return locked("Generating a consent motion");
    }

    /* -------- items -------- */

    if ((p = m("meetings/:id/sections/:sectionId/items")) && verb === "POST") {
      return ok(createItem(p.id, p.sectionId, requireBody(body)));
    }
    if ((p = m("meetings/:id/sections/:sectionId/items/:itemId"))) {
      if (verb === "PUT") {
        return ok(updateItem(p.id, p.sectionId, p.itemId, requireBody(body)));
      }
      if (verb === "DELETE") return ok(deleteItem(p.id, p.sectionId, p.itemId));
    }
    if (
      (p = m("meetings/:id/sections/:sectionId/items/:itemId/copy")) &&
      verb === "POST"
    ) {
      const target = String(requireBody(body).targetSectionId ?? "");
      const { item, meeting } = copyItem(p.id, p.sectionId, p.itemId, target);
      return ok({
        item,
        meetingId: meeting.id,
        meetingTitle: meeting.title,
        meetingDate: meeting.date,
        attachmentErrors: [],
      });
    }
    if (m("meetings/:id/sections/:sectionId/items/:itemId/generate-summary")) {
      return locked("AI summaries");
    }
    // The item editor's targeted-review tabs read past reviews on load. None
    // has been run here, and running one is a model call (locked below).
    if (m("meetings/:id/sections/:sectionId/items/:itemId/reviews") && verb === "GET") {
      return raw({ reviews: [], jobs: {} });
    }
    if (m("meetings/:id/sections/:sectionId/items/:itemId/reviews")) {
      return locked("AI reviews");
    }
    if (m("meetings/:id/sections/:sectionId/items/:itemId/summarize-note")) {
      return locked("AI summaries");
    }

    /* -------- attachments -------- */

    if (
      (p = m("meetings/:id/sections/:sectionId/items/:itemId/attachments")) &&
      verb === "POST"
    ) {
      const payload = requireBody(body);
      const mime = payload.mimeType;
      if (
        mime === "text/html" ||
        mime === HTML_PASTE_MIME ||
        (typeof payload.htmlContent === "string" && payload.htmlContent.length > 0)
      ) {
        return locked(
          mime === HTML_PASTE_MIME ? "HTML attachments" : "Link attachments",
        );
      }
      return ok(createAttachment(p.id, p.sectionId, p.itemId, payload));
    }
    if (
      (p = m(
        "meetings/:id/sections/:sectionId/items/:itemId/attachments/:attachmentId",
      ))
    ) {
      if (verb === "PUT") {
        return ok(
          updateAttachment(
            p.id,
            p.sectionId,
            p.itemId,
            p.attachmentId,
            requireBody(body),
          ),
        );
      }
      if (verb === "DELETE") {
        return ok(deleteAttachment(p.id, p.sectionId, p.itemId, p.attachmentId));
      }
    }
    if (
      m(
        "meetings/:id/sections/:sectionId/items/:itemId/attachments/:attachmentId/regenerate",
      ) &&
      verb === "POST"
    ) {
      return locked("AI file descriptions");
    }
    if (
      m(
        "meetings/:id/sections/:sectionId/items/:itemId/attachments/:attachmentId/privacy-check",
      ) &&
      verb === "GET"
    ) {
      // The privacy check reads uploaded files; the demo stores none.
      return ok({ enabled: false, level: null, reasons: [] });
    }

    // The document viewer and attachment prefetch fetch these without going
    // through createApi — prefix `/demo/api/attachments/:id/...`.
    if ((p = m("attachments/:attachmentId/summary")) && verb === "GET") {
      const attachment = findAttachmentAnywhere(p.attachmentId);
      return raw({ aiSummary: attachment.aiSummary ?? null });
    }
    if ((p = m("attachments/:attachmentId/file")) && verb === "GET") {
      const attachment = findAttachmentAnywhere(p.attachmentId);
      const bytes = getDemoAttachmentPdf(attachment.id);
      if (!bytes) return notFound("Attachment file not found");
      return {
        status: 200,
        body: null,
        raw: {
          bytes,
          contentType: "application/pdf",
          filename: attachment.fileName,
        },
      };
    }

    /* -------- status probes the editor polls -------- */
    //
    // All three callers treat a non-ok answer as "nothing to show", so the demo
    // says so plainly rather than inventing a status.

    if (m("meetings/:id/minutes-file") && verb === "GET") return ok([]);
    if (m("meetings/:id/minutes-status") && verb === "GET") return raw({});
    if (m("meetings/:id/ai-status") && verb === "GET") return raw({});
    if (m("meetings/:id/board-visits") && verb === "GET") return raw({});

    /* -------- everything that needs a server -------- */

    if (m("storage/upload-token")) return locked("File uploads");
    if (m("meetings/:id/agenda-pdf")) return locked("PDF downloads");
    if (m("meetings/:id/summary-pdf")) return locked("PDF downloads");
    if (m("meetings/:id/motion-pdf")) return locked("PDF downloads");
    // The Print menu prefetches this as it opens. Packets are already drawn
    // locked there, so answer quietly rather than raising the signup prompt
    // for a menu the visitor only opened.
    if (m("meetings/:id/packet/options") && verb === "GET") {
      return notFound("Board packets need an account.");
    }
    if (m("meetings/:id/feedback-pdf")) return locked("PDF downloads");
    if (m("meetings/:id/ai-minutes-pdf")) return locked("PDF downloads");
    if (m("meetings/:id/transcript-pdf")) return locked("PDF downloads");
    if (m("meetings/:id/packet")) return locked("The board packet");
    if (m("meetings/:id/minutes-mode-docx")) return locked("Minutes documents");
    if (segments[0] === "drive") return locked("Google Drive");
    if (segments[0] === "policies") return locked("The policy library");
    if (segments[0] === "admin") return locked("District settings");
    if (segments[0] === "settings") return locked("District settings");
    if (segments[0] === "templates") return locked("Agenda templates");

    return null;
  } catch (err) {
    if (err instanceof DemoNotFound) return notFound(err.message);
    throw err;
  }
}

/** Writes always carry a JSON body; a missing one is a bug in a caller. */
function requireBody(body: Record<string, unknown> | null) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (body ?? {}) as any;
}
