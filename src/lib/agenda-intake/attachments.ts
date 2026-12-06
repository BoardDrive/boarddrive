/**
 * Storing the files an emailed note came with — the I/O half.
 *
 * Which files are taken, and why, is decided by the pure rules in
 * ./attachment-rules.ts, whose header explains what an emailed file is and is
 * not allowed to do. This module applies them: it picks the district's storage
 * the way the upload dialog does, runs each accepted file through the same no-AI
 * ingest a district without AI uses, and then — only where the district's
 * consent mode covers it — starts the background jobs that describe and
 * summarize what was stored (./attachment-ai.ts).
 */
import { canAddAttachment } from "@/lib/permissions";
import { featureEnabled } from "@/lib/features-server";
import { getTenantSetting } from "@/lib/settings";
import { ingestAttachmentBasic } from "@/lib/attachments/ingest-basic";
import { resolveAttachmentAiEligibility } from "@/lib/attachments/ai-eligibility";
import { resolveMeetingDraftFolder } from "@/lib/google/drive";
import { credentialForTenant, driveCredentialAvailable } from "@/lib/google/drive-credential";
import { deleteStoredFile, putHostedFile } from "@/lib/storage/files";
import { incomingAttachmentPath } from "@/lib/storage/paths";
import { tenantHostedStorageAvailable } from "@/lib/storage/tenant-store";
import { DEFAULT_STORAGE_PROVIDER } from "@/lib/storage/types";
import { resolveUploadMode } from "@/lib/storage/upload-mode";
import { getFileWritesTo } from "@/lib/storage/writes-to";
import type { Plan } from "@/lib/tenant";
import { startAttachmentAi, type StoredAttachmentForAi } from "./attachment-ai";
import {
  EMAIL_ATTACHMENTS_BOARD_ONLY,
  planAttachments,
  type AttachmentOutcome,
  type AttachmentSkipReason,
  type InboundAttachment,
} from "./attachment-rules";

export * from "./attachment-rules";

interface StoreAttachmentsContext {
  tenantId: string;
  plan: Plan;
  meeting: { id: string; date: string; title: string; driveFolderId: string | null };
  section: { id: string; isPrivate: boolean };
  item: { id: string; title: string; isPrivate: boolean };
  /** The sender, as intake identified them. `role` is what `canAddAttachment` reads. */
  sender: { id: string; role: NonNullable<Parameters<typeof canAddAttachment>[0]>["role"]; label: string };
}

type Destination =
  | { kind: "hosted" }
  | { kind: "drive"; cred: Awaited<ReturnType<typeof credentialForTenant>>; parentFolderId: string };

/**
 * Where a request-less upload should go — the same answer the upload dialog
 * gets, from the same helper, so the two cannot disagree about a district's
 * storage. `null` means the district has nowhere to put a file.
 */
async function resolveDestination(ctx: StoreAttachmentsContext): Promise<Destination | null> {
  const { tenantId } = ctx;
  const [writesTo, hostedOk, driveCredential, driveRoot] = await Promise.all([
    getFileWritesTo(tenantId),
    tenantHostedStorageAvailable(tenantId),
    driveCredentialAvailable(tenantId),
    getTenantSetting("driveRootFolderId", tenantId),
  ]);
  const mode = resolveUploadMode({
    fileWritesTo: writesTo,
    hostedStorageConfigured: hostedOk,
    googleDriveConfigured: !!(driveCredential && driveRoot),
  });
  if (mode === "hosted") return { kind: "hosted" };
  if (mode === "drive") {
    const cred = await credentialForTenant(tenantId);
    // The tenant is passed explicitly: with no request, the ambient lookup would
    // find no district and reach for the platform's Drive root instead.
    const parentFolderId = await resolveMeetingDraftFolder(cred, ctx.meeting, tenantId);
    return { kind: "drive", cred, parentFolderId };
  }
  return null;
}

const LOG_TAG = "[/api/inbound/email]";

/**
 * Store the files an emailed note came with, on the item it created.
 *
 * Never throws and never fails the intake: the item is already saved, and a
 * file that could not be stored is a line in the reply, not a reason to report
 * the whole email as failed. One outcome per input, in order.
 *
 * Files are stored one after another, not in parallel — the ingest numbers each
 * attachment from the rows already on the item, and two at once would take the
 * same number.
 */
export async function storeEmailAttachments(
  ctx: StoreAttachmentsContext,
  attachments: InboundAttachment[]
): Promise<AttachmentOutcome[]> {
  if (attachments.length === 0) return [];

  const { verdicts } = planAttachments(attachments);
  const outcomes: AttachmentOutcome[] = attachments.map((a, i) => {
    const verdict = verdicts[i];
    return verdict.ok
      ? { name: a.filename, status: "skipped", reason: "failed" } // replaced below
      : { name: a.filename, status: "skipped", reason: verdict.reason };
  });
  const accepted = verdicts.flatMap((v, i) => (v.ok ? [i] : []));
  if (accepted.length === 0) return outcomes;

  const skipAll = (reason: AttachmentSkipReason) => {
    for (const i of accepted) outcomes[i] = { name: attachments[i].filename, status: "skipped", reason };
    return outcomes;
  };

  const user = { id: ctx.sender.id, role: ctx.sender.role };
  if (!canAddAttachment(user, ctx.sender.id)) return skipAll("not_permitted");

  try {
    if (!(await featureEnabled("driveUploadsEnabled", { tenantId: ctx.tenantId, plan: ctx.plan }))) {
      return skipAll("uploads_disabled");
    }
  } catch (err) {
    console.error(`${LOG_TAG} could not read the file-uploads switch:`, err);
    return skipAll("failed");
  }

  let destination: Destination | null;
  try {
    destination = await resolveDestination(ctx);
  } catch (err) {
    console.error(`${LOG_TAG} could not resolve where files go:`, err);
    return skipAll("failed");
  }
  if (!destination) return skipAll("no_storage");

  // Decided ONCE, before any file is stored, from the district's settings and the
  // item's privacy — nothing in the email is consulted. It only sets the consent
  // flag on the row and decides whether jobs are started afterwards; the file is
  // stored the same way either way. Fails closed.
  // Three capabilities, one consent rule: the file may be read for a
  // description and/or a new name (one call, every plan) and, separately, for a
  // summary (Pro). `ai` is the description/rename job and `summaryAi` the
  // summary; the row's consent flag is set when either may read the file.
  const eligibilityCtx = {
    tenantId: ctx.tenantId,
    plan: ctx.plan,
    sectionPrivate: ctx.section.isPrivate,
    itemPrivate: ctx.item.isPrivate,
  };
  const [ai, summaryAi] = await Promise.all([
    resolveAttachmentAiEligibility({
      ...eligibilityCtx,
      capability: ["aiFileDescriptionEnabled", "aiFileRenameEnabled"],
    }),
    resolveAttachmentAiEligibility({ ...eligibilityCtx, capability: "aiAttachmentSummaryEnabled" }),
  ]);
  const anyAi = ai.allowed || summaryAi.allowed;
  const stored: (StoredAttachmentForAi & { index: number })[] = [];

  for (const i of accepted) {
    const attachment = attachments[i];
    const verdict = verdicts[i];
    if (!verdict.ok || !attachment.content) continue;

    let hostedKey: string | null = null;
    try {
      let placement:
        | { kind: "hosted"; provider: typeof DEFAULT_STORAGE_PROVIDER; key: string }
        | { kind: "upload"; parentFolderId: string };
      if (destination.kind === "hosted") {
        // The key is ours, fresh per file — never anything the sender chose,
        // and a new uuid means it cannot replace an existing object.
        hostedKey = incomingAttachmentPath({
          tenantId: ctx.tenantId,
          meetingId: ctx.meeting.id,
          sectionId: ctx.section.id,
          itemId: ctx.item.id,
          uploadId: crypto.randomUUID(),
          fileName: attachment.filename,
        });
        await putHostedFile({
          tenantId: ctx.tenantId,
          key: hostedKey,
          buffer: attachment.content,
          contentType: verdict.mimeType,
        });
        placement = { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key: hostedKey };
      } else {
        placement = { kind: "upload", parentFolderId: destination.parentFolderId };
      }

      const { attachment: row } = await ingestAttachmentBasic({
        buffer: attachment.content,
        fileName: attachment.filename,
        mimeType: verdict.mimeType,
        meeting: ctx.meeting,
        section: ctx.section,
        item: ctx.item,
        isPrivate: EMAIL_ATTACHMENTS_BOARD_ONLY,
        actor: { id: ctx.sender.id, label: ctx.sender.label },
        placement,
        logTag: LOG_TAG,
        cred: destination.kind === "drive" ? destination.cred : undefined,
        tenantId: ctx.tenantId,
        aiConsent: anyAi,
        disclosureDetail: anyAi
          ? "email intake: the district's consent mode is 'always' and the content is public; filename scrubbed locally, then background jobs may describe and summarize the file"
          : "email intake: stored without AI (the district's consent mode does not cover an emailed file here); filename scrubbed locally, nothing sent",
      });
      outcomes[i] = { name: attachment.filename, status: "added", attachmentId: row.id };
      stored.push({ index: i, attachmentId: row.id, fileName: row.fileName, mimeType: row.mimeType });
    } catch (err) {
      // No file name in the log: a staff member names a file after its subject.
      console.error(`${LOG_TAG} could not store an emailed attachment:`, err);
      outcomes[i] = { name: attachment.filename, status: "skipped", reason: "failed" };
      if (hostedKey) {
        // The orphan sweep would clear it in a day; there is no reason to wait.
        await deleteStoredFile(
          { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key: hostedKey },
          ctx.tenantId
        ).catch(() => {});
      }
    }
  }

  // After every file is stored, so a slow or failing job cannot hold up or lose
  // a file. Only the files that actually made it onto the item.
  if (anyAi && stored.length > 0) {
    try {
      const started = await startAttachmentAi({
        tenantId: ctx.tenantId,
        item: { title: ctx.item.title },
        meeting: { date: ctx.meeting.date, title: ctx.meeting.title },
        files: stored.map(({ attachmentId, fileName, mimeType }) => ({ attachmentId, fileName, mimeType })),
        describe: ai.allowed,
        summary: summaryAi.allowed,
      });
      for (const s of stored) {
        const outcome = outcomes[s.index];
        if (outcome.status === "added" && started.has(s.attachmentId)) {
          outcomes[s.index] = { ...outcome, ai: true };
        }
      }
    } catch (err) {
      // startAttachmentAi does not throw. If it ever does, the files are stored
      // and must still be reported as stored: the caller's own safety net would
      // otherwise mark every one of them failed.
      console.error(`${LOG_TAG} starting the AI jobs failed (the files are stored):`, err);
    }
  }
  return outcomes;
}
