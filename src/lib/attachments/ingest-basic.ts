/**
 * Attachment ingest **without AI** — the path for a district whose AI file
 * descriptions are off (it switched them off, or the master AI switch is off),
 * and the path for uploads with no request to consent on (the email intake).
 *
 * `ingestAttachment()` (./ingest.ts) is the AI pipeline. It used to be
 * Pro-only; AI description and renaming are now on every plan, so its callers
 * gate on `featureEnabled("aiFileDescriptionEnabled")` and it imports six
 * symbols straight from `@/ee` — description generation, text extraction,
 * PII tracking and redaction, and the background summary workflow. That
 * capability check in its callers *is* the gate for all of them.
 *
 * This file exists instead of a conditional inside it: a separate, simpler
 * path that shares the *shape* of the AI one but none of its code, so that
 * nothing in here can reach a model.
 *
 * The property that matters: **there is no `@/ee` import in this file, and
 * there must never be one.** That makes AI leaking into this path structurally
 * impossible rather than conditionally prevented, and keeps the OSS build —
 * where every `@/ee` export is null — working here by construction.
 *
 * `@/lib/privacy/redact` is NOT a counter-example. It makes no model call and
 * no network call — in-process patterns plus a `compromise` name pass — which
 * is why it lives in `@/lib` rather than `@/ee`. Filenames are scrubbed on
 * every plan; see below.
 *
 * What this path gets: rotation-normalised bytes, a filename with personal
 * information stripped out, the file in the meeting's Drive folder, an
 * attachments row, the same privacy flooring, and a disclosure-log entry. What
 * it does not get: an AI description, an AI-derived filename, PII scanning of
 * the document *contents*, or a summary workflow.
 */
import {
  uploadFile,
  getFileMetadata,
  updateFileContent,
} from "@/lib/google/drive";
import type { DriveCredential } from "@/lib/google/drive-credential";
import { recordDisclosure } from "@/lib/disclosure-log";
import { redactPii } from "@/lib/privacy/redact";
import { deriveDeclinedNaming, fileLogLabel } from "./filename";
import { normalizePdfRotation } from "@/lib/pdf/rotate";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantId } from "@/lib/tenant";
import { attachments } from "@/lib/db/schema";
import { eq, type InferSelectModel } from "drizzle-orm";
import type { DrivePlacement } from "./ingest";
import {
  driveRowValues,
  hostedRowValues,
  putHostedFile,
  headHostedFile,
} from "@/lib/storage/files";
import { MissingTenantError } from "@/lib/storage/tenant";

export type BasicIngestResult = {
  status: "created";
  attachment: InferSelectModel<typeof attachments>;
};

/**
 * Upload (or adopt) an attachment for a tenant without AI features.
 *
 * Deliberately absent compared to the Pro pipeline:
 * - **no extractability check** — nothing is going to read the text, so a
 *   scanned PDF is as valid as any other file and the 409 round trip that
 *   prompts the user to confirm has nothing to warn them about
 * - **no `confirmNonExtractable`** for the same reason, which is why this
 *   never returns `"non-extractable"` and callers need no 409 branch
 * - **no AI rename** — the stored name is the uploader's own, scrubbed of
 *   personal information locally and stamped with the meeting, never a name a
 *   model wrote
 */
export async function ingestAttachmentBasic(params: {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
  /** `date`/`title` stamp the scrubbed filename, as on the AI path. */
  meeting: { id: string; date: string; title: string };
  section: { isPrivate: boolean };
  item: { id: string; isPrivate: boolean };
  /** Uploader's choice; floored by the item/section below. */
  isPrivate: boolean;
  actor: { id: string | null; label: string | null };
  placement: DrivePlacement;
  logTag: string;
  /**
   * The credential every Drive call below runs under, resolved once by the
   * caller. Optional on the hosted path — there is no Drive credential to pass.
   */
  cred?: DriveCredential;
  /**
   * For callers with no request — the inbound-email webhook is one. Every
   * tenant-scoped read and write below (the filename's staff-name allow-list,
   * the attachments row, the disclosure row, the hosted-object check) then goes
   * to this district explicitly instead of to whatever the request headers say,
   * which for a webhook is nothing. Request routes omit it.
   */
  tenantId?: string;
  /** Overrides the disclosure row's `detail`, which by default explains that the
   *  AI file descriptions are off or unavailable. A caller that skipped AI for another
   *  reason says so here. */
  disclosureDetail?: string;
  /**
   * Record that this file MAY be sent to the AI vendor. Default false, and every
   * request route leaves it false: this function makes no model call and never
   * will (see the header), so the flag only persists a decision the CALLER made
   * — the inbound-email path, which has decided from the district's consent mode
   * that a background job may describe and summarize the file afterwards. The
   * jobs re-read this flag from the row before they send anything.
   */
  aiConsent?: boolean;
}): Promise<BasicIngestResult> {
  const {
    fileName,
    mimeType,
    meeting,
    section,
    item,
    isPrivate: requestedPrivate,
    actor,
    placement,
    logTag,
    cred,
    disclosureDetail,
    aiConsent = false,
  } = params;
  let buffer = params.buffer;

  // Rotation normalisation is a plain PDF fix (`@/lib/pdf/rotate`, not EE), and
  // it matters more here than on Pro: with no AI rename or description, a
  // sideways scan is exactly what the board sees.
  let wasNormalized = false;
  if (mimeType === "application/pdf") {
    try {
      const { buffer: normalized, rotationsFixed } = await normalizePdfRotation(buffer);
      if (rotationsFixed > 0) {
        console.log(`${logTag} Normalized ${rotationsFixed} rotated page(s) — ${fileLogLabel(fileName)}`);
        buffer = Buffer.from(normalized);
        wasNormalized = true;
      }
    } catch (err) {
      console.error(`${logTag} PDF rotation normalization failed (continuing):`, err);
    }
  }

  const tenantId = params.tenantId ?? (await getTenantId());

  // Scrub the uploader's filename before it is stored anywhere. Staff name
  // files after their subject ("Ellery_Marcus_referral.pdf"), and on a
  // published agenda that filename is public notice — so leaving it verbatim
  // is the leak, not the safe default. Nothing is sent anywhere to do this:
  // `redactPii` is in-process, and with no typed sentence to refine,
  // deriveDeclinedNaming takes its local branch and calls no model.
  //
  // Fails CLOSED, matching the declined-consent path in ./ingest.ts: if
  // redaction cannot complete we drop the name rather than store one we could
  // not scan. The uploader sees the result in the Review Attachment dialog and
  // can type whatever they want over it.
  const ext = fileName.includes(".") ? "." + fileName.split(".").pop() : "";
  let finalFileName: string;
  try {
    const naming = await deriveDeclinedNaming({
      originalFileName: fileName,
      redact: (t) => redactPii(t, tenantId),
    });
    finalFileName = `${naming.base} - ${meeting.date} ${meeting.title}${ext}`;
  } catch (err) {
    console.error(`${logTag} Could not redact the uploaded filename:`, err);
    finalFileName = `Attachment - ${meeting.date} ${meeting.title}${ext}`;
  }

  const stored =
    placement.kind === "hosted"
      ? await (async () => {
          if (!tenantId) throw new MissingTenantError();
          if (wasNormalized) {
            await putHostedFile({
              tenantId,
              key: placement.key,
              buffer,
              contentType: mimeType,
            });
          }
          const meta = await headHostedFile(tenantId, placement.key);
          return hostedRowValues(placement, meta.size || buffer.length);
        })()
      : !cred
        ? (() => {
            throw new Error("Drive credential is required for Drive placement");
          })()
        : placement.kind === "upload"
          ? driveRowValues(
              ...(await (async () => {
                const f = await uploadFile(
                  cred,
                  finalFileName,
                  mimeType,
                  buffer,
                  placement.parentFolderId
                );
                return [f.id, f.size, f.webViewLink || ""] as const;
              })())
            )
          : await (async () => {
              if (wasNormalized) {
                await updateFileContent(cred, placement.driveFileId, mimeType, buffer);
              }
              // The route already read the link while checking the file's
              // folder; only ask Drive again when it did not.
              const webViewLink =
                placement.webViewLink ??
                (await getFileMetadata(cred, placement.driveFileId)).webViewLink;
              return driveRowValues(
                placement.driveFileId,
                buffer.length,
                webViewLink || ""
              );
            })();

  // Next sort order from the current max, not the count — a previously deleted
  // row leaves a gap, so [0, 2] has length 2 while 2 is already taken.
  const db = await getTenantDb(params.tenantId);
  const existingAttachments = await db.query.attachments.findMany({
    where: eq(attachments.agendaItemId, item.id),
    columns: { sortOrder: true },
  });
  const nextSortOrder =
    existingAttachments.reduce((max, a) => Math.max(max, a.sortOrder), -1) + 1;

  // Same flooring rule as the Pro pipeline: marking an attachment private is
  // always allowed, marking it public cannot override a private item or
  // section.
  const effectivePrivate = requestedPrivate || item.isPrivate || section.isPrivate;

  const [attachment] = await db
    .insert(attachments)
    .values({
      agendaItemId: item.id,
      fileName: finalFileName,
      // No description: one would have to be written by a model or a human,
      // and neither happened here. The uploader can type one in the Review
      // Attachment dialog.
      description: null,
      driveFileId: stored.driveFileId,
      storageKey: stored.storageKey,
      storageProvider: stored.storageProvider,
      mimeType,
      fileSize: stored.fileSize,
      sortOrder: nextSortOrder,
      isPrivate: effectivePrivate,
      // False unless the caller decided otherwise (see the param). Persisted
      // false by every request route so the regeneration routes — which run
      // long after this request and do not re-check the plan — never treat this
      // file as consented content if the tenant later upgrades.
      aiConsent,
      url: stored.url,
    })
    .returning();

  // Logged even though nothing was disclosed, so the audit trail has no gaps:
  // an attachment with no disclosure row would be indistinguishable from one
  // whose logging failed.
  await recordDisclosure({
    attachmentId: attachment.id,
    meetingId: meeting.id,
    agendaItemId: item.id,
    event: aiConsent ? "consent_granted" : "consent_declined",
    aiConsent,
    actorUserId: actor.id,
    actorLabel: actor.label,
    wasPrivate: effectivePrivate,
    detail:
      disclosureDetail ??
      "basic ingest: AI file descriptions are off for this district; filename scrubbed locally, nothing sent",
    tenantId: params.tenantId,
  });

  return { status: "created", attachment };
}
