import {
  uploadFile,
  renameFile,
  getFileMetadata,
  updateFileContent,
} from "@/lib/google/drive";
import type { DriveCredential } from "@/lib/google/drive-credential";
import {
  driveRowValues,
  hostedRowValues,
  putHostedFile,
  headHostedFile,
  type FilePlacement,
} from "@/lib/storage/files";
import { MissingTenantError } from "@/lib/storage/tenant";
import {
  generateFileDescription,
  nameFromTypedDescription,
  withAiTracking,
  withAiDispatchTracking,
  withPiiTracking,
  redactPii,
  isFileTextExtractable,
  extractRawTextForRedaction,
  attachmentSummaryWorkflow,
} from "@/ee";
import type { AiDispatch, PiiCounts, PiiDetail } from "@/ee";
import { recordDisclosure } from "@/lib/disclosure-log";
import { runPrivacyCheck } from "@/lib/attachments/privacy-check-run";
import { assessSensitivity, type SensitivityLevel } from "@/lib/attachments/sensitivity";
import { redactHead } from "@/lib/privacy/redact-head";
import { deriveDeclinedNaming, fileLogLabel } from "@/lib/attachments/filename";
import { getPlatformSetting } from "@/lib/settings";
import { normalizePdfRotation } from "@/lib/pdf/rotate";
import {
  DEFAULT_FULL_EXTRACT_CHARS,
  DEFAULT_PDF_SUMMARY_PAGES,
  DEFAULT_TEXT_EXTRACT_CHARS,
} from "@/lib/constants";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantId } from "@/lib/tenant";
import { AI_BUCKET, consumeAiQuota } from "@/lib/ai-quota";
import { start } from "workflow/api";
import { after } from "next/server";
import { attachments } from "@/lib/db/schema";
import { eq, type InferSelectModel } from "drizzle-orm";
import type { PhaseTimer } from "@/lib/phase-timer";

/**
 * Where the attachment's bytes end up:
 * - "upload": the pipeline uploads the buffer to the given Drive folder
 *   (legacy multipart route and the picker copy route).
 * - "existing": the browser already PUT the bytes straight to Drive via a
 *   resumable session; the pipeline only rewrites the content if server-side
 *   normalization changed it.
 * - "hosted": the browser already PUT the bytes to private hosted storage.
 */
export type DrivePlacement = FilePlacement;

export type IngestResult =
  | { status: "non-extractable" }
  | {
      status: "created";
      attachment: InferSelectModel<typeof attachments>;
      aiWarning: string | null;
      piiCounts: PiiCounts;
      nonExtractable: boolean;
    };

/**
 * Shared attachment pipeline: PDF rotation normalization → text
 * extractability check (409 contract handled by the caller) → AI description
 * + Drive placement in parallel → AI rename → attachments row → background
 * summary workflow (only when `summary` is set).
 *
 * Callers must have already authenticated, resolved `describe`, `rename` and
 * `summary` with `resolveFileAiParts()` (taking this path only when one of them
 * is on), and validated the meeting/section/item chain (see
 * validateAttachmentTarget).
 * Returns "non-extractable" without touching Drive or the DB when the file
 * has no readable text and the user hasn't confirmed yet.
 */
export async function ingestAttachment(params: {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
  meeting: { id: string; date: string; title: string };
  section: { id: string; isPrivate: boolean };
  item: { id: string; title: string; isPrivate: boolean };
  confirmNonExtractable: boolean;
  /**
   * Whether the uploader consented to this file's contents reaching the LLM.
   * Collected in the upload UI BEFORE the request is made — the decision has
   * to precede the disclosure, because a send cannot be undone.
   */
  aiConsent: boolean;
  /**
   * Whether to start the background summary workflow after the upload. Decided
   * by the caller from the Pro-floored `aiAttachmentSummaryEnabled` capability;
   * the description and rename above do not depend on it. Passed in rather than
   * read from the settings table here: that read ignored the plan, so a district
   * downgraded from Pro with a stale "true" would have kept getting summaries
   * once this pipeline stopped being Pro-only.
   */
  summary: boolean;
  /**
   * Whether to keep the model's description (`aiFileDescriptionEnabled`) and
   * its file name (`aiFileRenameEnabled`). One call returns both; it is skipped
   * when both are off. A name not taken from the model is scrubbed locally, the
   * same as a file the model could not read.
   */
  describe: boolean;
  rename: boolean;
  /**
   * Whether to run the attachment privacy check (`attachmentPrivacyCheckEnabled`,
   * beta) — a separate send of the full redacted text, started after the
   * response. A file the check cannot read (no text, consent declined) is
   * recorded as "unknown" instead, which stops at publish.
   */
  privacy: boolean;
  /**
   * Whether the uploader marked this attachment private, answered in the same
   * pre-upload modal as consent. Only ever tightens visibility — a file in a
   * private item or section stays private regardless.
   */
  isPrivate: boolean;
  /**
   * Human-written description, required when aiConsent is false. Replaces the
   * AI-generated name/description and is redacted before storage — a staffer
   * typing "Referral for Jane Smith" would otherwise reintroduce exactly the
   * leak declining consent was meant to prevent.
   */
  declinedDescription?: string;
  /** Who uploaded the file and answered the consent questions. */
  actor: { id: string; label: string };
  placement: DrivePlacement;
  logTag: string;
  /**
   * The credential every Drive call below runs under, resolved once by the
   * caller rather than re-resolved here. Optional on the hosted path — there
   * is no Drive credential to pass. Drive callers still pass the same
   * credential they used to place or validate the file, so "same request,
   * same credential" stays structural.
   */
  cred?: DriveCredential;
  /** Records each phase's duration for the caller's single timing log line. */
  timer?: PhaseTimer;
}): Promise<IngestResult> {
  const {
    fileName,
    mimeType,
    meeting,
    section,
    item,
    confirmNonExtractable,
    aiConsent,
    summary,
    describe,
    rename,
    privacy,
    isPrivate: requestedPrivate,
    declinedDescription,
    actor,
    placement,
    logTag,
    cred,
    timer,
  } = params;
  let buffer = params.buffer;

  // Only for AI-workflow attribution below — cheap (proxy header, no DB read)
  // and unrelated to which Drive credential is in use, which the caller
  // already resolved and passed in as `cred`.
  const tenantId = await getTenantId();

  // Normalize rotation metadata before any irreversible side effects so the
  // extractability check below sees the same bytes that will be stored.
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
  timer?.lap("normalize");

  // Skip the check for images — text-less is expected.
  let nonExtractable = false;
  if (!mimeType.startsWith("image/") && isFileTextExtractable) {
    try {
      nonExtractable = !(await isFileTextExtractable(buffer, mimeType, fileName));
    } catch (err) {
      console.error(`${logTag} Text extractability check failed:`, err);
    }
  }

  // If OCR is enabled, scanned PDFs can be processed — skip the 409 and let
  // extractTextFromFile fall back to Document AI internally.
  if (nonExtractable && mimeType === "application/pdf") {
    const ocrEnabled = await getPlatformSetting("ocrEnabled");
    if (ocrEnabled === "true") nonExtractable = false;
  }

  timer?.lap("extractable");

  // First request for a non-extractable file: bail so the caller can return
  // 409 and the client can prompt. The user re-submits with
  // confirmNonExtractable=true to proceed anyway (and skip AI, since it has
  // nothing to read).
  if (nonExtractable && !confirmNonExtractable) {
    return { status: "non-extractable" };
  }

  // Run AI description and Drive placement in parallel — they're independent,
  // and on Pro tenants the AI call is the dominant latency source.
  //
  // We do ONE upfront extraction here and reuse it for both the description
  // (this request) and the attachment summary (background workflow). The
  // description prompt only needs the first ~3 000 chars, so only that much is
  // redacted before the model call; the summary's full ~30 000 char slice is
  // redacted concurrently with it. Without the shared extraction, both flows
  // independently downloaded, extracted, and scanned the same file.
  let aiWarning: string | null = null;
  let piiCounts: PiiCounts = {};
  let piiDetail: PiiDetail = {};
  // Which model the content actually went to, for the disclosure row below.
  // Two different paths can dispatch — the document itself when consent was
  // granted, and the uploader's typed sentence when it was declined — and both
  // land on the same row, so one accumulator serves both.
  let aiDispatch: AiDispatch | null = null;
  // The single gate for every AI call in this function — it covers both the
  // inline description below and the background summary workflow at the end,
  // which is already nested under `runAi`.
  //
  // Two independent reasons to skip: the file has no readable text (the model
  // can't read it and redaction can't scan it), or the uploader declined to
  // send it. Consent is checked here rather than after the fact because the
  // disclosure is irreversible.
  let runAi = !nonExtractable && aiConsent && (describe || rename || summary);
  // The name/description call. Skipped when the district wants neither half;
  // the summary, if on, then extracts the file itself in its workflow.
  const analyze = describe || rename;
  // The description now and the summary workflow after are two model calls,
  // two units of the district's daily allowance. An upload is never refused for
  // want of budget — the file is stored and named locally, the same fallback a
  // failed model call gets — but it does not run past the cap. (aiWarning tells
  // the uploader why there is no AI description.)
  if (runAi && tenantId) {
    const quota = await consumeAiQuota(tenantId, AI_BUCKET, (analyze ? 1 : 0) + (summary ? 1 : 0));
    if (!quota.allowed) {
      runAi = false;
      aiWarning = `This district has reached its daily limit of ${quota.limit} AI requests, so the file was added without an AI name, description or summary.`;
    }
  }
  // AI and placement run concurrently, so their phases are timed on their own
  // clocks rather than as laps.
  const measure = <T>(name: string, work: Promise<T>): Promise<T> =>
    timer ? timer.measure(name, work) : work;
  const aiPromise: Promise<{
    analysis: { fileName: string; description: string } | null;
    extractedText: string | null;
  }> = runAi && analyze
    ? (async () => {
        try {
          // withAiTracking must wrap the full-text redaction below — counts are
          // only captured for redactPii calls made while a piiContext is active.
          let fullRedactionFailed = false;
          let descCounts: PiiCounts = {};
          let descDetail: PiiDetail = {};
          const tracked = await withAiTracking(async () => {
            // Parsed once, at the summary budget. This text is UNREDACTED and
            // goes nowhere until one of the redactPii calls below has run on it.
            const rawText = extractRawTextForRedaction
              ? await measure(
                  "extract",
                  extractRawTextForRedaction(buffer, mimeType, fileName, {
                    maxChars: DEFAULT_FULL_EXTRACT_CHARS,
                    maxPages: DEFAULT_PDF_SUMMARY_PAGES,
                  }) as Promise<string | null>
                )
              : null;
            if (rawText === null) {
              // No text layer — images, and anything else with no extractor.
              // There is nothing to send: redaction only operates on text, so a
              // file we cannot read is a file we cannot make safe. Skip the
              // model entirely rather than falling back to raw bytes.
              console.log(`${logTag} Skipping AI — no extractable text in ${mimeType}`);
              return { analysis: null, extractedText: null };
            }

            // The description needs only the head of the document, so only
            // that slice is redacted before the model call. It runs in a nested
            // scope whose counts are discarded: the slice is a subset of the
            // full text redacted below, and adding it would double-count every
            // entity in it. Its pseudonyms are numbered per call, so its
            // [PERSON_1] need not match the full text's — harmless, since the
            // two go to different consumers and are never joined.
            //
            // Fails closed: a throw here rejects the whole scope, so nothing
            // is sent to the model.
            //
            // redactHead redacts a little past the budget and trims the end, so
            // an entity split by the cut cannot reach the model as a fragment.
            const desc = await measure(
              "redact-desc",
              withPiiTracking(() =>
                redactHead(rawText, DEFAULT_TEXT_EXTRACT_CHARS, (t) => redactPii(t))
              )
            );
            descCounts = desc.counts;
            descDetail = desc.detail;

            // The full text is only for the summary workflow, so it is redacted
            // while the model call is in flight. Not simply started here: the
            // name pass is synchronous CPU, and begun before the send it would
            // block the event loop ahead of the request (whose own filename
            // redaction awaits a DB read) and overlap nothing. `onSend` starts
            // it once the request is under way. It runs in this scope, so its
            // counts are the ones the disclosure row reports — the same number
            // a single full-text pass gave.
            let startFullRedaction!: () => void;
            const fullRedactionGo = new Promise<void>((resolve) => {
              startFullRedaction = resolve;
            });
            const fullRedaction = fullRedactionGo.then(() =>
              measure("redact-full", redactPii(rawText))
            );
            // Marks the rejection handled for the paths that throw before
            // awaiting it; the await below still sees it.
            fullRedaction.catch(() => {});

            const analysis = await measure(
              "model",
              generateFileDescription(buffer, mimeType, fileName, {
                extractedText: desc.result,
                onSend: startFullRedaction,
              }) as Promise<{ fileName: string; description: string } | null>
            );
            // No-op when `onSend` already fired; a model failure throws past
            // this and leaves an unstarted pass unstarted.
            startFullRedaction();

            let extractedText: string | null = null;
            try {
              extractedText = await fullRedaction;
            } catch (err) {
              // The description already went out redacted, so keep it. The
              // workflow gets no text and extracts + redacts the file itself,
              // failing closed there just as it does here.
              console.error(`${logTag} Full-text redaction failed; summary will re-extract:`, err);
              fullRedactionFailed = true;
            }
            return { analysis, extractedText };
          });
          if (fullRedactionFailed) {
            // Without the full-text counts, report the slice's — a lower bound
            // on what was redacted from the content that was actually sent.
            for (const [type, n] of Object.entries(descCounts)) {
              tracked.counts[type] = (tracked.counts[type] ?? 0) + n;
            }
            for (const [type, d] of Object.entries(descDetail)) {
              const prev = tracked.detail[type] ?? { total: 0, distinct: 0 };
              tracked.detail[type] = { total: prev.total + d.total, distinct: prev.distinct + d.distinct };
            }
          }
          piiCounts = tracked.counts;
          piiDetail = tracked.detail;
          aiDispatch = tracked.dispatch;
          const { analysis, extractedText } = tracked.result ?? { analysis: null, extractedText: null };
          return { analysis, extractedText };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(`${logTag} AI description/rename failed (continuing):`, message);
          aiWarning = message;
          return { analysis: null, extractedText: null };
        }
      })()
    : Promise.resolve({ analysis: null, extractedText: null });

  const placementPromise: Promise<{
    driveFileId: string | null;
    storageKey: string | null;
    storageProvider: string | null;
    url: string | null;
    fileSize: number;
  }> =
    placement.kind === "hosted"
      ? (async () => {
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
        ? Promise.reject(new Error("Drive credential is required for Drive placement"))
        : placement.kind === "upload"
          ? uploadFile(cred, fileName, mimeType, buffer, placement.parentFolderId).then((f) =>
              driveRowValues(f.id, f.size, f.webViewLink || "")
            )
          : (async () => {
              // Bytes are already in Drive — only rewrite them if normalization
              // changed the buffer. The file id stays stable either way.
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

  const [aiResult, stored] = await Promise.all([
    measure("ai", aiPromise),
    measure("placement", placementPromise),
  ]);
  timer?.lap("ai+placement");
  const { analysis, extractedText } = aiResult;

  const ext = fileName.includes(".") ? "." + fileName.split(".").pop() : "";
  let aiDescription: string | null = null;
  let finalFileName = fileName;
  // Tracks whether the declined-consent sentence was sent to the model for a
  // label. Distinct from `runAi`, which is about the document.
  let declinedNamingRefined = false;

  // Each half of the model's answer is kept only where its switch is on.
  if (analysis && describe) aiDescription = analysis.description;

  if (analysis && rename) {
    // Build new filename: short AI name + meeting date + original extension
    finalFileName = `${analysis.fileName} - ${meeting.date} ${meeting.title}${ext}`;
  } else if (!aiConsent) {
    // Consent declined: name and describe the file without sending anything.
    // Both the typed sentence and the fallback filename go through redaction —
    // free text a human typed can carry a student name just as easily as the
    // document can, and the stored fileName reaches later prompts.
    try {
      // Tracked even though consent was declined: the sentence IS a
      // disclosure, smaller than the document but real, so the row that
      // records it should name the model that received it.
      const tracked = await withAiDispatchTracking(() =>
        deriveDeclinedNaming({
          typed: declinedDescription,
          originalFileName: fileName,
          redact: (t) => redactPii(t),
          // The redacted sentence — and only that — goes to the model for a
          // clean label. The document never does.
          refine: nameFromTypedDescription
            ? (safe) =>
                nameFromTypedDescription(safe) as Promise<{
                  fileName: string;
                  description: string;
                } | null>
            : undefined,
        })
      );
      const naming = tracked.result;
      aiDispatch = tracked.dispatch;
      declinedNamingRefined = naming.refined;
      aiDescription = naming.description;
      finalFileName = `${naming.base} - ${meeting.date} ${meeting.title}${ext}`;
    } catch (err) {
      console.error(`${logTag} Could not redact the declined-consent naming:`, err);
      finalFileName = `Attachment - ${meeting.date} ${meeting.title}${ext}`;
    }
  } else {
    // Consent was granted but no AI name is being used — renaming is switched
    // off, an unreadable scan with OCR off, or the model failed. This used to leave the uploader's filename
    // stored verbatim, which is the one case where consenting to AI produced a
    // LESS private result than declining it. Scrub it the same way the
    // declined path does: local only, and with no typed sentence to refine,
    // deriveDeclinedNaming calls no model.
    if (runAi && analyze && !analysis) console.warn(`${logTag} AI returned no analysis for:`, fileLogLabel(fileName), mimeType);
    try {
      const naming = await deriveDeclinedNaming({
        originalFileName: fileName,
        redact: (t) => redactPii(t),
      });
      finalFileName = `${naming.base} - ${meeting.date} ${meeting.title}${ext}`;
    } catch (err) {
      console.error(`${logTag} Could not redact the uploaded filename:`, err);
      finalFileName = `Attachment - ${meeting.date} ${meeting.title}${ext}`;
    }
  }

  timer?.lap("naming");

  // The privacy check reads the document, so it runs only where the uploader
  // consented and there is text to read. Where it cannot run, the row says so
  // ("unknown") rather than staying blank: a file nobody could check is
  // exactly the one to look at before publishing, and a declined file is often
  // declined because it is sensitive.
  let privacyLevel: SensitivityLevel | "pending" | null = null;
  let privacyReasons: string[] | null = null;
  if (privacy) {
    if (nonExtractable) {
      const a = assessSensitivity({ hasText: false, model: null, piiCounts: null });
      privacyLevel = a.level;
      privacyReasons = a.reasons;
    } else if (!aiConsent) {
      privacyLevel = "unknown";
      privacyReasons = ["Not checked: AI reading was declined for this file. Look at it before publishing."];
    } else {
      privacyLevel = "pending";
    }
  }

  // The Drive rename starts now and is not waited on by the upload. Nothing in
  // the app reads the Drive name — the attachment row's fileName is what every
  // view and download uses — so the only visible effect is that the file keeps
  // its original name in the Drive folder for a moment after the response.
  // Production timing showed the rename (~620ms) outlasting the DB work it ran
  // beside, so waiting for it cost ~400ms on every upload.
  //
  // It is handed to after() in the `finally` below rather than left floating:
  // a serverless instance can be frozen once the response is sent, and after()
  // keeps it alive until the rename settles. It never rejects: a failed rename
  // is logged and the upload continues, as it always has.
  const driveFileId = stored.driveFileId;
  const renameStartedAt = performance.now();
  const renamePromise: Promise<void> =
    finalFileName !== fileName && driveFileId && cred
      ? renameFile(cred, driveFileId, finalFileName).then(
          () => {
            console.log(
              `${logTag} Drive rename finished ${Math.round(performance.now() - renameStartedAt)}ms after it started`
            );
          },
          (err) => {
            console.error(`${logTag} Drive rename failed (continuing):`, err);
          }
        )
      : Promise.resolve();

  // Work finished after the response is sent — see runAfterResponse.
  const afterResponse: (() => Promise<void>)[] = [() => renamePromise];

  try {
    // Compute next sort order from the current max — using count would collide
    // with existing rows whenever an attachment was previously deleted (e.g.
    // rows [0, 2] has length 2, but 2 is already taken).
    const db = await getTenantDb();
    const existingAttachments = await db.query.attachments.findMany({
      where: eq(attachments.agendaItemId, item.id),
      columns: { sortOrder: true },
    });
    const nextSortOrder =
      existingAttachments.reduce((max, a) => Math.max(max, a.sortOrder), -1) + 1;

    // Create attachment record in DB
    const [attachment] = await db
      .insert(attachments)
      .values({
        agendaItemId: item.id,
        fileName: finalFileName,
        description: aiDescription,
        driveFileId: stored.driveFileId,
        storageKey: stored.storageKey,
        storageProvider: stored.storageProvider,
        mimeType,
        fileSize: stored.fileSize,
        sortOrder: nextSortOrder,
        // Inherit privacy from the item or its section so files uploaded
        // into private items/sections don't appear on the public agenda
        // until an admin deliberately flips them back to public.
        // The uploader's choice, floored by the parent's. Marking an attachment
        // private is always allowed; marking it public cannot override a private
        // item or section.
        isPrivate: requestedPrivate || item.isPrivate || section.isPrivate,
        // Persisted so the regeneration routes, which run long after this
        // request, honor the same decision instead of re-sending declined
        // content.
        aiConsent,
        url: stored.url,
        privacyLevel,
        privacyReasons,
        privacyCheckedAt: privacyLevel && privacyLevel !== "pending" ? new Date() : null,
      })
      .returning();

    timer?.lap("db");
    await recordDisclosure({
      attachmentId: attachment.id,
      meetingId: meeting.id,
      agendaItemId: item.id,
      event: aiConsent ? "consent_granted" : "consent_declined",
      aiConsent,
      actorUserId: actor.id,
      actorLabel: actor.label,
      wasPrivate: requestedPrivate || item.isPrivate || section.isPrivate,
      piiCounts: piiDetail,
      dispatch: aiDispatch,
      detail: runAi && analyze
        ? "ingest: AI processing ran on document contents"
        : runAi
          ? "ingest: nothing sent at upload; the summary workflow reads the document and logs its own send"
          : declinedNamingRefined
          ? "ingest: document not sent; uploader's redacted description sent for file naming"
          : "ingest: nothing sent to AI",
    });

    // Kick off the background AI summary when the caller enabled it (Pro; skip
    // non-extractable files — there's nothing to summarize). tenantId resolved
    // once, near the top.
    //
    // Started after the response, like the rename: nothing in the response
    // depends on it, and handing the run to the workflow service cost up to
    // ~0.4s of every upload. The summary itself takes far longer than that, so
    // the viewer's "no summary yet" state is unchanged. Failures are logged,
    // as they always were — a summary that never starts never failed the upload.
    if (runAi && summary && tenantId) {
      const summaryTenantId = tenantId;
      const attachmentId = attachment.id;
      afterResponse.push(async () => {
        try {
          await start(attachmentSummaryWorkflow, [{
            attachmentId,
            mimeType,
            fileName: finalFileName,
            itemTitle: item.title,
            tenantId: summaryTenantId,
            extractedText,
            // The summary is a second send of this document's text, after the
            // description above; it logs itself under the uploader.
            disclosure: {
              meetingId: meeting.id,
              agendaItemId: item.id,
              actor: { userId: actor.id, label: actor.label },
              detail: "AI attachment summary generated after upload",
            },
          }]);
          console.log(`${logTag} Summary workflow started for attachment ${attachmentId} (${finalFileName})`);
        } catch (err) {
          console.error(`${logTag} Failed to start summary workflow for ${attachmentId}:`, err);
        }
      });
    }

    // The privacy check, after the response like the summary: it reads up to
    // 30,000 characters and nothing in the response depends on it. It reuses
    // the full redacted extract when the description call made one.
    if (privacyLevel === "pending" && tenantId) {
      const job = {
        tenantId,
        attachmentId: attachment.id,
        meetingId: meeting.id,
        agendaItemId: item.id,
        originalFileName: fileName,
        mimeType,
        buffer,
        redactedText: extractedText,
        piiCounts: extractedText !== null ? piiCounts : null,
        wasPrivate: attachment.isPrivate,
        actor,
        logTag,
      };
      afterResponse.push(() => runPrivacyCheck(job));
    }

    timer?.lap("disclosure");
    return { status: "created", attachment, aiWarning, piiCounts, nonExtractable };
  } finally {
    await runAfterResponse(afterResponse);
  }
}

/**
 * Run upload side effects that the response does not depend on after it is
 * sent. after() keeps the serverless instance alive until they settle, which a
 * floating promise would not — an instance can be frozen once the response is
 * out. Each task must handle its own errors; they run concurrently.
 *
 * after() throws outside a request scope. Every caller today is a route, but a
 * script or test calling ingestAttachment should still see the work done, so
 * that case awaits it instead.
 */
async function runAfterResponse(tasks: (() => Promise<void>)[]): Promise<void> {
  if (tasks.length === 0) return;
  const runAll = () => Promise.all(tasks.map((task) => task())).then(() => {});
  try {
    after(runAll);
  } catch {
    await runAll();
  }
}
