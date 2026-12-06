/**
 * Durable indexing of an uploaded policy manual (production / Vercel).
 *
 * Local dev uses runPolicyIndex() directly — see start-policy-index.ts.
 */
import {
  markPolicyIndexProcessing,
  extractAndParsePolicyDocument,
  embedAndStorePolicyChunks,
  markPolicyIndexFailed,
  type PolicyIndexPayload,
} from "@/ee/policies/run-policy-index";
// From the leaf module, NOT from run-policy-index: this one is called in the
// workflow body itself, so whatever it imports is bundled for an environment
// without Node.js built-ins. See the note in index-error.ts.
import { displayableIndexError } from "@/ee/policies/index-error";

export type { PolicyIndexPayload } from "@/ee/policies/run-policy-index";

async function markProcessing(documentId: string, tenantId: string): Promise<void> {
  "use step";
  await markPolicyIndexProcessing(documentId, tenantId);
}

async function extractAndParse(
  documentId: string,
  tenantId: string
): Promise<Awaited<ReturnType<typeof extractAndParsePolicyDocument>>> {
  "use step";
  return extractAndParsePolicyDocument(documentId, tenantId);
}

async function embedAndStore(
  documentId: string,
  prepared: Awaited<ReturnType<typeof extractAndParsePolicyDocument>>,
  tenantId: string
): Promise<void> {
  "use step";
  await embedAndStorePolicyChunks(documentId, prepared, tenantId);
}

async function markFailed(documentId: string, message: string, tenantId: string): Promise<void> {
  "use step";
  await markPolicyIndexFailed(documentId, message, tenantId);
}

export async function policyIndexWorkflow(payload: PolicyIndexPayload): Promise<void> {
  "use workflow";
  const { documentId, tenantId } = payload;

  await markProcessing(documentId, tenantId);
  try {
    const prepared = await extractAndParse(documentId, tenantId);
    await embedAndStore(documentId, prepared, tenantId);
  } catch (err) {
    // Full detail to the log, a safe summary to the row the admin will read.
    console.error(`[policy-index] document ${documentId} failed:`, err);
    await markFailed(documentId, displayableIndexError(err), tenantId);
  }
}
