/**
 * The three things AI may do with an uploaded file's contents, each its own
 * district switch:
 *
 * - `describe` — a one-line description (`aiFileDescriptionEnabled`, every plan)
 * - `rename`   — a clearer file name (`aiFileRenameEnabled`, every plan)
 * - `summary`  — the background summary (`aiAttachmentSummaryEnabled`, Pro)
 *
 * Description and renaming come from ONE model call that returns both; the
 * switches decide which half is applied, not how many calls are made. With both
 * off that call is skipped. The summary is a separate send and runs whatever
 * the other two say.
 *
 * - `privacy` — the attachment privacy check (`attachmentPrivacyCheckEnabled`,
 *   beta): a separate send of the full redacted text to a decision model,
 *   run after the upload responds (src/lib/attachments/privacy-check-run.ts).
 */
import { featureEnabled, type FeatureContext } from "@/lib/features-server";

export interface FileAiParts {
  describe: boolean;
  rename: boolean;
  summary: boolean;
  privacy: boolean;
}

export const NO_FILE_AI: FileAiParts = { describe: false, rename: false, summary: false, privacy: false };

/** Whether the upload-time name/description call should run at all. */
export function wantsAnalysis(parts: FileAiParts): boolean {
  return parts.describe || parts.rename;
}

/** Whether any part reads the file — i.e. whether consent is worth asking for. */
export function readsFile(parts: FileAiParts): boolean {
  return parts.describe || parts.rename || parts.summary || parts.privacy;
}

export async function resolveFileAiParts(ctx?: FeatureContext): Promise<FileAiParts> {
  const [describe, rename, summary, privacy] = await Promise.all([
    featureEnabled("aiFileDescriptionEnabled", ctx),
    featureEnabled("aiFileRenameEnabled", ctx),
    featureEnabled("aiAttachmentSummaryEnabled", ctx),
    featureEnabled("attachmentPrivacyCheckEnabled", ctx),
  ]);
  return { describe, rename, summary, privacy };
}
