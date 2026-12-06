import {
  describeStoredAttachment,
  gateAttachmentDescription,
  saveAttachmentDescription,
  type DescriptionGate,
  type FileAnalysis,
} from "@/ee/attachments/describe-stored-attachment";

interface AttachmentDescriptionPayload {
  attachmentId: string;
  tenantId: string;
  /** For the new name: `<AI name> - <date> <title>.ext`. */
  meeting: { date: string; title: string };
  /**
   * The name the file was stored under when this was scheduled. The new name
   * replaces it only while it is still that — a person who has renamed the file
   * since keeps their name.
   */
  expectedFileName: string;
}

/**
 * Describe and rename a file that arrived with no one to consent for it — an
 * emailed attachment. Started by the inbound-email path
 * (`src/lib/agenda-intake/attachment-ai.ts`) after the file is stored and only
 * when the district's consent mode covers it. The summary is a separate,
 * existing workflow (`attachmentSummaryWorkflow`); the two are independent so
 * either can fail, or be skipped, without the other.
 *
 * Every step takes `tenantId` and re-resolves everything from it: a durable step
 * can resume in a fresh invocation, where ambient request context does not exist
 * and a handle or credential captured earlier is gone. The logic is in
 * `describe-stored-attachment.ts`, where it can be tested without the runtime.
 */
async function checkStillAllowed(attachmentId: string, tenantId: string): Promise<DescriptionGate> {
  "use step";
  return gateAttachmentDescription(attachmentId, tenantId);
}

async function describeFile(
  attachmentId: string,
  tenantId: string,
  gate: Extract<DescriptionGate, { ok: true }>
): Promise<FileAnalysis | null> {
  "use step";
  return describeStoredAttachment({ attachmentId, tenantId, gate });
}

async function saveDescription(
  attachmentId: string,
  tenantId: string,
  analysis: FileAnalysis,
  meeting: { date: string; title: string },
  expectedFileName: string,
  parts: { describe: boolean; rename: boolean }
): Promise<void> {
  "use step";
  await saveAttachmentDescription({ attachmentId, tenantId, analysis, meeting, expectedFileName, parts });
}

export async function attachmentDescriptionWorkflow(
  payload: AttachmentDescriptionPayload
): Promise<void> {
  "use workflow";
  const { attachmentId, tenantId, meeting, expectedFileName } = payload;
  const gate = await checkStillAllowed(attachmentId, tenantId);
  if (!gate.ok) {
    console.log(`[attachment-description-workflow] Skipped ${attachmentId}: ${gate.reason}`);
    return;
  }
  const analysis = await describeFile(attachmentId, tenantId, gate);
  if (!analysis) return;
  await saveDescription(attachmentId, tenantId, analysis, meeting, expectedFileName, gate.parts);
}
