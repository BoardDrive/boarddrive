/**
 * Describe and rename a file that is already stored — the logic behind
 * `attachmentDescriptionWorkflow` (../workflows/attachment-description.ts).
 *
 * The upload pipeline does this inline, during the request, for a person who
 * just answered the consent dialog. A file that came in by email has no such
 * person and no request, so it is stored first (`ingestAttachmentBasic`) and
 * described afterwards, here. Kept as plain functions rather than inside the
 * workflow file so they can be tested without the workflow runtime; the
 * workflow's steps are thin wrappers over them.
 *
 * ── What every function here assumes about tenants ──────────────────
 *
 * Nothing. There is no request, so each one takes `tenantId` and passes it to
 * everything tenant-scoped it calls. The AI-usage context is established around
 * the model calls too, which is what attributes the spend to the district and
 * what lets `redactPii` find its staff-name allow-list.
 *
 * ── The safeguards are re-checked, not remembered ───────────────────
 *
 * The job may run minutes after the file was stored. Between the two a person
 * may have switched AI off, moved the file's item into a closed session, written
 * their own description, or renamed the file — so `gate` looks at the row and the
 * district's settings again, and `save` only fills a blank description and only
 * replaces the name it was told to expect.
 *
 * Text only, redacted first, and only the head of the document: the description
 * needs the first few thousand characters and nothing else. Same limits and the
 * same order as the upload path (extract → redact head → describe).
 *
 * ── One core, two callers ───────────────────────────────────────────
 *
 * `describeFileBytes` is the part that must not differ between them: extract,
 * redact, send, record what left. The background job (`describeStoredAttachment`)
 * and the regenerate route (a person clicking "regenerate", already consented for
 * this file) both call it. What they do NOT share is policy, and that stays with
 * each: the job gates on settings and writes conditionally so it never clobbers a
 * person's edit; the route was asked by a person to overwrite, so it does. A
 * change to what is redacted, or to what the log says was sent, is made once.
 */
import { and, eq, isNull } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { attachments } from "@/lib/db/schema";
import { fileRef } from "@/lib/storage/file-ref";
import { getFileBuffer } from "@/lib/storage/files";
import { recordDisclosure } from "@/lib/disclosure-log";
import { runWithAiUsageContext } from "@/lib/ai-usage-context";
import { resolveAttachmentAiEligibility } from "@/lib/attachments/ai-eligibility";
import { redactHead, REDACT_HEAD_MARGIN } from "@/lib/privacy/redact-head";
import { redactPii } from "@/lib/privacy/redact";
import {
  DEFAULT_FULL_EXTRACT_CHARS,
  DEFAULT_PDF_SUMMARY_PAGES,
  DEFAULT_TEXT_EXTRACT_CHARS,
} from "@/lib/constants";
import { renameFile } from "@/lib/google/drive";
import { credentialForTenant } from "@/lib/google/drive-credential";
import { extractRawTextForRedaction, generateFileDescription } from "@/ee/ai";
import { withAiTracking } from "@/ee/ai/dispatch";
import type { PiiCounts } from "@/lib/privacy/redact";

const LOG_TAG = "[attachment-description]";

/** `attachments.file_name` is varchar(500). */
const MAX_FILE_NAME = 500;

export interface DescriptionGateOpen {
  ok: true;
  mimeType: string;
  fileName: string;
  meetingId: string;
  itemId: string;
  /**
   * Which halves of the model's answer the district takes: the description
   * (`aiFileDescriptionEnabled`) and the new name (`aiFileRenameEnabled`). At
   * least one is true, or the gate would not be open.
   */
  parts: FileAiHalves;
}
export interface FileAiHalves {
  describe: boolean;
  rename: boolean;
}
export type DescriptionGate = DescriptionGateOpen | { ok: false; reason: string };

export interface FileAnalysis {
  fileName: string;
  description: string;
}

interface ModelOutcome {
  analysis: FileAnalysis | null;
  /** The model call threw after the content was sent; the message for the caller. */
  modelError: string | null;
  /** Full redacted text, when the caller asked for it (`wantSummaryText`). */
  extractedText: string | null;
}

/** What `describeFileBytes` found. Never throws for anything it can name. */
type DescribeResult =
  | {
      status: "described";
      analysis: FileAnalysis;
      /** The whole redacted text (up to the summary budget) when asked for, else null. */
      extractedText: string | null;
      piiCounts: PiiCounts;
    }
  /** Nothing readable — an image, an unreadable scan. Nothing was sent. */
  | { status: "no_text" }
  /** Prepare or model failure. `error` is the message; if content did leave, the
   *  disclosure row was still written. */
  | { status: "failed"; error: string };

/**
 * The name the upload pipeline gives an AI-described file:
 * `<short AI name> - <meeting date> <meeting title><.ext>`. Trimmed from the
 * title if it would overflow the column, so the extension always survives.
 */
export function aiFileName(base: string, date: string, title: string, ext: string): string {
  const head = `${base} - ${date} `;
  const room = MAX_FILE_NAME - head.length - ext.length;
  return `${head}${title.slice(0, Math.max(0, room))}${ext}`;
}

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? fileName.slice(dot) : "";
}

/**
 * Is this file still allowed to be read? Every reason to say no is checked from
 * the row and the district's settings NOW, not from what was true when the job
 * was scheduled.
 */
export async function gateAttachmentDescription(
  attachmentId: string,
  tenantId: string
): Promise<DescriptionGate> {
  const db = await getTenantDb(tenantId);
  const row = await db.query.attachments.findFirst({
    where: eq(attachments.id, attachmentId),
    with: { agendaItem: { with: { section: true } } },
  });
  if (!row) return { ok: false, reason: "missing" };
  // The flag the email path set when it decided; also cleared by anything that
  // withdraws consent later, which is why it is read here and not assumed.
  if (!row.aiConsent) return { ok: false, reason: "no_consent" };
  const ref = fileRef(row);
  if (ref?.kind !== "drive" && ref?.kind !== "hosted") return { ok: false, reason: "no_bytes" };
  // A person's own description, or one already written, is not replaced.
  if (row.description) return { ok: false, reason: "already_described" };

  const { agendaItem } = row;
  // One call serves both switches; each is asked on its own so the save below
  // applies only the halves the district still wants.
  const eligibilityCtx = {
    tenantId,
    sectionPrivate: agendaItem.section.isPrivate,
    itemPrivate: agendaItem.isPrivate,
  };
  const [describe, rename] = await Promise.all([
    resolveAttachmentAiEligibility({ ...eligibilityCtx, capability: "aiFileDescriptionEnabled" }),
    resolveAttachmentAiEligibility({ ...eligibilityCtx, capability: "aiFileRenameEnabled" }),
  ]);
  if (!describe.allowed && !rename.allowed) return { ok: false, reason: describe.reason };

  return {
    ok: true,
    mimeType: row.mimeType,
    fileName: row.fileName,
    meetingId: agendaItem.section.meetingId,
    itemId: agendaItem.id,
    parts: { describe: describe.allowed, rename: rename.allowed },
  };
}

/**
 * Extract a file's text, redact it, ask the model for a name and description,
 * and record what left — the core both callers share.
 *
 * `wantSummaryText` also redacts the WHOLE text (to the summary budget) and hands
 * it back, for a caller that feeds the summary workflow. The description head is
 * then simply the start of that redacted text, so nothing is redacted twice and
 * the counts are not doubled. Without it only the head is redacted
 * (`redactHead`), which is all the background job needs.
 *
 * Redaction fails closed: a throw there means no model call. A model failure is
 * caught INSIDE the tracked scope so the dispatch it noted — the content did
 * reach the vendor — still comes back and is recorded.
 */
export async function describeFileBytes(args: {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  tenantId: string;
  trigger: "request" | "workflow";
  wantSummaryText: boolean;
  disclosure: {
    attachmentId: string;
    meetingId: string;
    itemId: string;
    actorUserId: string | null;
    actorLabel: string;
    wasPrivate: boolean;
    /** The `detail` for the row: when a result came back, and when the call failed. */
    detail: { described: string; failed: string };
  };
}): Promise<DescribeResult> {
  const { buffer, mimeType, fileName, tenantId, wantSummaryText, disclosure } = args;

  return runWithAiUsageContext({ tenantId, trigger: args.trigger }, async () => {
    let tracked: Awaited<ReturnType<typeof withAiTracking<ModelOutcome | null>>>;
    try {
      // withAiTracking wraps the redaction too: PII counts are only captured for
      // redactPii calls made while its context is active.
      tracked = await withAiTracking(async (): Promise<ModelOutcome | null> => {
        const rawText = await extractRawTextForRedaction(buffer, mimeType, fileName, {
          maxChars: wantSummaryText
            ? DEFAULT_FULL_EXTRACT_CHARS
            : DEFAULT_TEXT_EXTRACT_CHARS + REDACT_HEAD_MARGIN,
          maxPages: DEFAULT_PDF_SUMMARY_PAGES,
        });
        // No text layer (an image, an unreadable scan): nothing to send, and
        // redaction only works on text, so bytes are never sent instead.
        if (rawText === null) return null;

        let extractedText: string | null = null;
        let head: string;
        if (wantSummaryText) {
          extractedText = await redactPii(rawText, tenantId);
          head = extractedText.slice(0, DEFAULT_TEXT_EXTRACT_CHARS);
        } else {
          head = await redactHead(rawText, DEFAULT_TEXT_EXTRACT_CHARS, (t) => redactPii(t, tenantId));
        }
        try {
          const analysis = await generateFileDescription(buffer, mimeType, fileName, {
            extractedText: head,
            tenantId,
          });
          return { analysis, modelError: null, extractedText };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(`${LOG_TAG} the description call failed:`, message);
          return { analysis: null, modelError: message, extractedText };
        }
      });
    } catch (err) {
      // Extraction or redaction failed, so nothing was sent and there is nothing
      // to record. Redaction fails closed: a throw here means no model call.
      console.error(`${LOG_TAG} could not prepare the file for a description:`, err);
      return { status: "failed", error: err instanceof Error ? err.message : String(err) };
    }

    // A row when content went to the model — including a call that then failed.
    // None when nothing left: no text, or AI switched off before the send.
    if (tracked.dispatch) {
      await recordDisclosure({
        attachmentId: disclosure.attachmentId,
        meetingId: disclosure.meetingId,
        agendaItemId: disclosure.itemId,
        event: "ai_sent",
        aiConsent: true,
        actorUserId: disclosure.actorUserId,
        actorLabel: disclosure.actorLabel,
        wasPrivate: disclosure.wasPrivate,
        piiCounts: tracked.detail,
        dispatch: tracked.dispatch,
        detail: tracked.result?.modelError ? disclosure.detail.failed : disclosure.detail.described,
        tenantId,
      });
    }

    const outcome = tracked.result;
    if (!outcome) return { status: "no_text" };
    if (outcome.modelError) return { status: "failed", error: outcome.modelError };
    if (!outcome.analysis) return { status: "failed", error: "AI description generation failed" };
    return {
      status: "described",
      analysis: outcome.analysis,
      extractedText: outcome.extractedText,
      piiCounts: tracked.counts,
    };
  });
}

/**
 * The background job's use of the core: read the stored bytes, describe the
 * head, and return the analysis — or null, never a throw. A description is a
 * nicety, and a durable step that throws is retried, which would send the same
 * content again.
 */
export async function describeStoredAttachment(args: {
  attachmentId: string;
  tenantId: string;
  gate: DescriptionGateOpen;
}): Promise<FileAnalysis | null> {
  const { attachmentId, tenantId, gate } = args;
  const db = await getTenantDb(tenantId);
  const row = await db.query.attachments.findFirst({ where: eq(attachments.id, attachmentId) });
  const ref = row ? fileRef(row) : null;
  if (ref?.kind !== "drive" && ref?.kind !== "hosted") return null;
  const buffer = await getFileBuffer(ref, tenantId);

  const result = await describeFileBytes({
    buffer,
    mimeType: gate.mimeType,
    fileName: gate.fileName,
    tenantId,
    trigger: "workflow",
    wantSummaryText: false,
    disclosure: {
      attachmentId,
      meetingId: gate.meetingId,
      itemId: gate.itemId,
      actorUserId: null,
      actorLabel: "email intake (background job)",
      wasPrivate: false,
      detail: {
        described: "emailed attachment: description and file name",
        failed: "emailed attachment: description requested; the call failed before a result came back",
      },
    },
  });
  return result.status === "described" ? result.analysis : null;
}

/**
 * Write the description, and the new name, onto the row — each only where its
 * switch is on (`parts`), and only where a person has not got there first.
 *
 * Each write is conditional in SQL, not checked-then-written: the description
 * only fills a blank, and the name only replaces `expectedFileName`. A file
 * renamed in the meantime keeps its name and still gets its description.
 */
export async function saveAttachmentDescription(args: {
  attachmentId: string;
  tenantId: string;
  analysis: FileAnalysis;
  meeting: { date: string; title: string };
  expectedFileName: string;
  parts: FileAiHalves;
}): Promise<{ saved: boolean; renamed: boolean }> {
  const { attachmentId, tenantId, analysis, meeting, expectedFileName, parts } = args;
  const db = await getTenantDb(tenantId);
  const row = await db.query.attachments.findFirst({
    where: eq(attachments.id, attachmentId),
    columns: { fileName: true, driveFileId: true },
  });
  if (!row) return { saved: false, renamed: false };

  const newName = aiFileName(analysis.fileName, meeting.date, meeting.title, extensionOf(row.fileName));

  let renamed = false;
  let updated: { id: string }[] = [];
  if (parts.rename && row.fileName === expectedFileName) {
    updated = await db
      .update(attachments)
      .set(
        parts.describe
          ? { description: analysis.description, fileName: newName, updatedAt: new Date() }
          : { fileName: newName, updatedAt: new Date() }
      )
      .where(
        and(
          eq(attachments.id, attachmentId),
          parts.describe ? isNull(attachments.description) : undefined,
          eq(attachments.fileName, expectedFileName)
        )
      )
      .returning({ id: attachments.id });
    renamed = updated.length > 0;
  }
  if (updated.length === 0 && parts.describe) {
    updated = await db
      .update(attachments)
      .set({ description: analysis.description, updatedAt: new Date() })
      .where(and(eq(attachments.id, attachmentId), isNull(attachments.description)))
      .returning({ id: attachments.id });
  }

  // Nothing in the app reads a file's name from Drive — the row's is what every
  // view and download uses — so the rename is tidiness in the district's own
  // folder, and a failure of it is logged, not raised.
  if (renamed && row.driveFileId) {
    try {
      await renameFile(await credentialForTenant(tenantId), row.driveFileId, newName);
    } catch (err) {
      console.error(`${LOG_TAG} Drive rename failed (continuing):`, err);
    }
  }
  return { saved: updated.length > 0, renamed };
}
