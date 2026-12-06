import { NextResponse } from "next/server";
import { canOverrideAiConsent } from "@/lib/permissions";
import type { AuthenticatedUser } from "@/lib/api-auth";
import { recordDisclosure } from "@/lib/disclosure-log";
import { getAttachmentConsentMode, isAiEnabled } from "@/lib/ai-settings";

export interface ResolvedConsent {
  aiConsent: boolean;
  /** Effective privacy: the uploader's choice, floored by the parent's. */
  isPrivate: boolean;
  declinedDescription?: string;
}

/**
 * Decide whether this upload may be sent to the AI vendor, and enforce who is
 * allowed to say yes.
 *
 * Two axes, deliberately independent:
 *  - `isPrivate` controls who can SEE the attachment. Much private material is
 *    private for optics, not because it holds student data.
 *  - AI consent controls whether its CONTENTS leave for a third party.
 *
 * Closed-session content (a private section or item) defaults to no AI. That
 * default can be overridden — some closed sessions are real-estate or
 * bargaining matters with no student data in them — but only by the roles that
 * administer agendas, and every override is written to the disclosure log with
 * the acting user's id.
 */
export async function resolveAiConsent(
  user: AuthenticatedUser,
  ctx: {
    section: { isPrivate: boolean };
    item: { id: string; isPrivate: boolean };
    meetingId: string;
    requestedConsent: boolean;
    requestedPrivate: boolean;
    declinedDescription?: string;
    /**
     * True when a human deliberately answered the consent modal for this one
     * file (the regeneration routes), as opposed to a routine upload where the
     * district-level mode may have answered for them.
     */
    explicitRequest?: boolean;
  }
): Promise<ResolvedConsent | { response: NextResponse }> {
  const parentIsPrivate = ctx.section.isPrivate || ctx.item.isPrivate;
  // Private is one-way here: an uploader can always mark a file private, but
  // cannot make one public inside a private item or section.
  const isPrivate = ctx.requestedPrivate || parentIsPrivate;

  // The district may have taken this decision out of the uploader's hands.
  // In those modes the answer is derived HERE rather than read from the
  // request body — the client is told not to show the modal, but a client is
  // not a control, and "always" must not become a way to send closed-session
  // content by posting aiConsent:true.
  if (!(await isAiEnabled())) {
    return { aiConsent: false, isPrivate };
  }

  const mode = await getAttachmentConsentMode();

  // "never" admits no exceptions, including regeneration. A district that
  // switched attachment processing off did not mean "unless someone clicks
  // the button again".
  if (mode === "never") {
    return { aiConsent: false, isPrivate };
  }

  // "Always" auto-sends only for routine public content. Closed-session still
  // behaves like "ask": the uploader must confirm (and may override), so fall
  // through to the consent / override checks below.
  if (mode === "always" && !ctx.explicitRequest && !parentIsPrivate) {
    return { aiConsent: true, isPrivate };
  }

  // "never" already returned above — no override path exists for it.

  if (ctx.requestedConsent && parentIsPrivate) {
    if (!canOverrideAiConsent(user)) {
      return {
        response: NextResponse.json(
          {
            error:
              "AI processing of closed-session attachments requires an administrator override.",
          },
          { status: 403 }
        ),
      };
    }
    await recordDisclosure({
      meetingId: ctx.meetingId,
      agendaItemId: ctx.item.id,
      event: "consent_override",
      aiConsent: true,
      actorUserId: user.id,
      actorLabel: user.email ?? user.name ?? user.id,
      overrideByUserId: user.id,
      wasPrivate: true,
      detail: "AI processing authorized on closed-session content",
    });
    return { aiConsent: true, isPrivate };
  }

  if (!ctx.requestedConsent) {
    // The description is optional. When it is omitted the naming falls back to
    // the file's own redacted name — see deriveDeclinedNaming.
    const described = (ctx.declinedDescription ?? "").trim();
    return {
      aiConsent: false,
      isPrivate,
      declinedDescription: described || undefined,
    };
  }

  return { aiConsent: true, isPrivate };
}
