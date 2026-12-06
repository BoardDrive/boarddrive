import type {
  Meeting,
  MeetingType,
  Section,
  AgendaItem,
  Attachment,
  CreateMeeting,
  UpdateMeeting,
  CreateSection,
  UpdateSection,
  CreateAgendaItem,
  UpdateAgendaItem,
  CreateAttachment,
  UpdateAttachment,
  PromptWithValue,
  Template,
  CreateTemplateInput,
  TemplateUpdate,
} from "./types";
import { parseReleasedMeeting, type ReleasedMeetingRef } from "@/lib/released-meeting";
import { announceSettingsChange } from "@/lib/settings-broadcast";
import type { HelpVideoProgress } from "./help/reward-config";
import {
  isWriteMethod,
  markTenantDataMutated,
} from "./tenant-data-freshness";

/**
 * A failed API call, with the parts of the body a caller may need to act on.
 *
 * Routes answer a refusal with `{ error, code?, upgradeUrl? }`, and a plain
 * `Error` threw all but the message away — so a district told to "upgrade" got
 * no way to reach the page that sells them the upgrade. Anything that only
 * reads `err.message` keeps working unchanged; this is additive.
 */
export class ApiError extends Error {
  readonly status: number;
  /** Machine-readable reason, e.g. `meeting-limit`, `plan-no-drive`. */
  readonly code?: string;
  /** Relative path to the billing page, when the refusal is one money can fix. */
  readonly upgradeUrl?: string;
  /** FREE: the meeting that already holds the district's one release. */
  readonly releasedMeeting?: ReleasedMeetingRef;

  constructor(message: string, status: number, body: Record<string, unknown>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    if (typeof body.code === "string") this.code = body.code;
    if (typeof body.upgradeUrl === "string") this.upgradeUrl = body.upgradeUrl;
    const released = parseReleasedMeeting(body.releasedMeeting);
    if (released) this.releasedMeeting = released;
  }
}

function makeRequest(prefix: string, deferRefresh: boolean) {
  return async function request<T>(
    url: string,
    options?: RequestInit
  ): Promise<T> {
    const res = await fetch(`${prefix}/api${url}`, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });

    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new ApiError(body.error || `API error: ${res.status}`, res.status, body);
    }

    // Every write in the app funnels through here, and none of them are server
    // actions — so this is where Next has to be told its cached route payloads
    // are out of date. Marked only after a 2xx: a rejected write changed
    // nothing. See @/lib/tenant-data-freshness.
    if (isWriteMethod(options?.method)) markTenantDataMutated({ defer: deferRefresh });

    const json = await res.json();
    return json.data;
  };
}

/**
 * @param options.deferRefresh  For a caller whose own page renders nothing on
 *   the server — the agenda and item editors are client shells fed by
 *   `/edit-data`. Their writes still mark the router cache dirty, but the
 *   invalidation waits for the user to leave rather than re-rendering the app
 *   chrome behind an autosave. See markTenantDataMutated's `defer`.
 */
export function createApi(
  tenantSlug?: string | null,
  options?: { deferRefresh?: boolean }
) {
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const request = makeRequest(prefix, options?.deferRefresh === true);
  return {
  meetings: {
    get: (id: string) => request<Meeting>(`/meetings/${id}`),

    create: (data: CreateMeeting & { applyTemplate?: boolean; templateId?: string }) =>
      request<Meeting>("/meetings", {
        method: "POST",
        body: JSON.stringify(data),
      }),

    update: (id: string, data: UpdateMeeting) =>
      request<Meeting>(`/meetings/${id}`, {
        method: "PUT",
        body: JSON.stringify(data),
      }),

    delete: (id: string) =>
      request<Meeting>(`/meetings/${id}`, { method: "DELETE" }),

    publish: (id: string) =>
      request<Meeting>(`/meetings/${id}/publish`, { method: "POST" }),

    unpublish: (id: string) =>
      request<Meeting>(`/meetings/${id}/unpublish`, { method: "POST" }),

    cloneSources: () =>
      request<
        {
          id: string;
          title: string;
          type: MeetingType;
          date: string;
          status: "DRAFT" | "PUBLISHED";
        }[]
      >("/meetings/clone-sources"),

    moveTargets: () =>
      request<
        {
          id: string;
          title: string;
          type: MeetingType;
          date: string;
          status: "DRAFT" | "REVIEW";
        }[]
      >("/meetings/move-targets"),

    clone: (sourceId: string, data: CreateMeeting) =>
      request<Meeting>(`/meetings/${sourceId}/clone`, {
        method: "POST",
        body: JSON.stringify(data),
      }),

    applyTemplate: (meetingId: string, data: { templateId?: string } = {}) =>
      request<{
        sectionsCreated: number;
        itemsCreated: number;
        templateId?: string;
        templateName?: string;
      }>(`/meetings/${meetingId}/apply-template`, {
        method: "POST",
        body: JSON.stringify(data),
      }),
  },

  sections: {
    create: (meetingId: string, data: CreateSection) =>
      request<Section>(`/meetings/${meetingId}/sections`, {
        method: "POST",
        body: JSON.stringify(data),
      }),

    update: (meetingId: string, sectionId: string, data: UpdateSection) =>
      request<Section>(
        `/meetings/${meetingId}/sections/${sectionId}`,
        { method: "PUT", body: JSON.stringify(data) }
      ),

    delete: (meetingId: string, sectionId: string) =>
      request<Section>(
        `/meetings/${meetingId}/sections/${sectionId}`,
        { method: "DELETE" }
      ),

    /**
     * Reposition the agenda in ONE request.
     *
     * Titles ride along because the ordinal prefix ("1.", "A.") is stored
     * rather than derived, so moving one section renames everything below it.
     * The builder used to persist that with a PUT per section and per item, in
     * sequence — about sixty serial round trips for a ten-section agenda.
     */
    reorder: (
      meetingId: string,
      order: {
        id: string;
        sortOrder: number;
        title?: string;
        items?: { id: string; sortOrder?: number; title?: string }[];
      }[]
    ) =>
      request<{ success: boolean }>(
        `/meetings/${meetingId}/sections/reorder`,
        { method: "PUT", body: JSON.stringify({ order }) }
      ),
  },

  items: {
    create: (
      meetingId: string,
      sectionId: string,
      data: CreateAgendaItem
    ) =>
      request<AgendaItem>(
        `/meetings/${meetingId}/sections/${sectionId}/items`,
        { method: "POST", body: JSON.stringify(data) }
      ),

    update: (
      meetingId: string,
      sectionId: string,
      itemId: string,
      data: UpdateAgendaItem
    ) =>
      request<AgendaItem>(
        `/meetings/${meetingId}/sections/${sectionId}/items/${itemId}`,
        { method: "PUT", body: JSON.stringify(data) }
      ),

    delete: (meetingId: string, sectionId: string, itemId: string) =>
      request<AgendaItem>(
        `/meetings/${meetingId}/sections/${sectionId}/items/${itemId}`,
        { method: "DELETE" }
      ),

    copy: (meetingId: string, sectionId: string, itemId: string, data: { targetSectionId: string }) =>
      request<{
        item: AgendaItem;
        meetingId: string;
        meetingTitle: string;
        meetingDate: string;
        attachmentErrors: string[];
      }>(
        `/meetings/${meetingId}/sections/${sectionId}/items/${itemId}/copy`,
        { method: "POST", body: JSON.stringify(data) }
      ),

    // Pro, AI-gated: same prompt and inputs either way — `target` only picks
    // which field the (HTML-wrapped) result is written into, `aiSummary`
    // ("Board Summary"/Private note) by default, or `description`. `mode`
    // defaults to "overwrite"; pass "append" to add the result after any
    // existing content in that field instead of replacing it. Reads
    // title/description/recommendedAction/attachments off the DB row, not
    // the request body — callers must PUT their latest field values first if
    // the item was created before those fields were typed.
    generateSummary: (
      meetingId: string,
      sectionId: string,
      itemId: string,
      target?: "description" | "aiSummary",
      mode?: "append" | "overwrite"
    ) =>
      request<AgendaItem>(
        `/meetings/${meetingId}/sections/${sectionId}/items/${itemId}/generate-summary`,
        { method: "POST", body: JSON.stringify({ target, mode }) }
      ),

    // Pro, AI-gated: writes the Private note at `targetWords`, from one of
    // three sources — a dictated transcript (passed here, never stored), the
    // item's own content (read off the row), or the text already in the note
    // (passed here, so the caller's unsaved edits are what gets condensed). Unlike generateSummary it writes nothing —
    // the caller inserts the returned html into the live editor and saves with
    // the rest of the item, so an unsaved Private note isn't clobbered.
    summarizeNote: (
      meetingId: string,
      sectionId: string,
      itemId: string,
      payload: {
        source: "dictation" | "item" | "note";
        /** The field the result is for; defaults to the Private note. */
        target?: "note" | "description";
        transcript?: string;
        text?: string;
        targetWords: number;
      }
    ) =>
      request<{ summary: string; html: string }>(
        `/meetings/${meetingId}/sections/${sectionId}/items/${itemId}/summarize-note`,
        { method: "POST", body: JSON.stringify(payload) }
      ),
  },

  attachments: {
    create: (
      meetingId: string,
      sectionId: string,
      itemId: string,
      data: CreateAttachment
    ) =>
      request<Attachment>(
        `/meetings/${meetingId}/sections/${sectionId}/items/${itemId}/attachments`,
        { method: "POST", body: JSON.stringify(data) }
      ),

    update: (
      meetingId: string,
      sectionId: string,
      itemId: string,
      attachmentId: string,
      data: UpdateAttachment
    ) =>
      request<Attachment>(
        `/meetings/${meetingId}/sections/${sectionId}/items/${itemId}/attachments/${attachmentId}`,
        { method: "PUT", body: JSON.stringify(data) }
      ),

    // The attachment privacy check's result for one file (beta). `level` is
    // null when the file was never checked, "pending" while the check runs.
    privacyCheck: (meetingId: string, sectionId: string, itemId: string, attachmentId: string) =>
      request<AttachmentPrivacyCheck>(
        `/meetings/${meetingId}/sections/${sectionId}/items/${itemId}/attachments/${attachmentId}/privacy-check`
      ),

    delete: (
      meetingId: string,
      sectionId: string,
      itemId: string,
      attachmentId: string
    ) =>
      request<Attachment>(
        `/meetings/${meetingId}/sections/${sectionId}/items/${itemId}/attachments/${attachmentId}`,
        { method: "DELETE" }
      ),

    // Re-reads the file already on disk and regenerates its AI name and
    // description; the longer aiSummary is kicked off in the background and
    // lands on the row a few seconds later. `aiConsent: true` is the button
    // click itself acting as the per-file consent decision — the route still
    // enforces "never" mode and the private-content override role check
    // server-side regardless of what's sent here.
    regenerate: (
      meetingId: string,
      sectionId: string,
      itemId: string,
      attachmentId: string,
      data: { aiConsent: boolean; isPrivate: boolean }
    ) =>
      request<{ fileName: string; description: string | null }>(
        `/meetings/${meetingId}/sections/${sectionId}/items/${itemId}/attachments/${attachmentId}/regenerate`,
        { method: "POST", body: JSON.stringify(data) }
      ),
  },

  settings: {
    get: () => request<Record<string, string>>("/settings"),

    update: async (data: Partial<Record<string, string>>) => {
      const saved = await request<Record<string, string>>("/settings", {
        method: "PUT",
        body: JSON.stringify(data),
      });
      // Pages rendered from these settings (the minutes editor) catch up.
      announceSettingsChange(Object.keys(data));
      return saved;
    },

    /** The district's inbound agenda address. Derived rather than stored, so
     *  it is not part of the settings map above. Null when the deployment has
     *  no receiving domain configured. */
    agendaEmail: () =>
      request<{ address: string | null }>("/settings/agenda-email"),
  },

  templates: {
    list: () => request<Template[]>("/templates"),

    create: (data: CreateTemplateInput) =>
      request<Template>("/templates", {
        method: "POST",
        body: JSON.stringify(data),
      }),

    update: (id: string, data: TemplateUpdate) =>
      request<Template>(`/templates/${id}`, {
        method: "PUT",
        body: JSON.stringify(data),
      }),

    delete: (id: string) =>
      request<{ success: boolean }>(`/templates/${id}`, { method: "DELETE" }),
  },

  prompts: {
    list: () => request<PromptWithValue[]>("/admin/prompts"),

    update: (key: string, value: string) =>
      request<PromptWithValue[]>("/admin/prompts", {
        method: "PUT",
        body: JSON.stringify({ key, value }),
      }),

    reset: (key: string) =>
      request<{ success: boolean }>(`/admin/prompts/${key}`, { method: "DELETE" }),
  },

  // Help videos watched, and the gift card they count toward (src/lib/help/rewards.ts).
  helpVideos: {
    progress: () => request<HelpVideoProgress>("/help/videos/progress"),

    record: (key: string, action: "start" | "complete") =>
      request<HelpVideoProgress>(`/help/videos/${encodeURIComponent(key)}`, {
        method: "POST",
        body: JSON.stringify({ action }),
      }),
  },

  helpRewardParticipants: {
    get: () => request<HelpRewardParticipants>("/admin/help-rewards/participants"),

    set: (userIds: string[]) =>
      request<{ participants: string[] }>("/admin/help-rewards/participants", {
        method: "PUT",
        body: JSON.stringify({ userIds }),
      }),
  },
  };
}

/** GET …/attachments/[attachmentId]/privacy-check. */
export interface AttachmentPrivacyCheck {
  /** The beta is on for this district. */
  enabled: boolean;
  /** null: never checked. "pending": running. Otherwise a SensitivityLevel. */
  level: "pending" | "high" | "review" | "low" | "unknown" | null;
  reasons: string[];
}

export interface HelpRewardParticipants {
  enabled: boolean;
  max: number;
  threshold: number;
  amountCents: number;
  participants: string[];
  slotHolders: string[];
  candidates: { id: string; name: string; email: string }[];
}
