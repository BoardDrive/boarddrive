/**
 * Policy manual indexing — download, parse, embed, store.
 *
 * Shared by the durable workflow (production) and the dev inline runner. Every
 * function takes an explicit tenantId because neither path can rely on request
 * headers after the HTTP handler returns.
 */
import { eq } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { policyDocuments, policyChunks } from "@/lib/db/schema";
import { getFileBuffer, storedRefFromRow } from "@/lib/storage/files";
import { extractPdfPages, pageForOffset, stripPageMarkers } from "@/ee/policies/pdf-pages";
import { parsePolicySections } from "@/ee/policies/parse-policies";
import { chunkTextWithOffsets } from "@/ee/policies/chunk";
import { embedTexts } from "@/ee/policies/embedder";
import { PolicyIndexError, displayableIndexError } from "@/ee/policies/index-error";
import { runWithAiUsageContext } from "@/lib/ai-usage-context";

export { PolicyIndexError, displayableIndexError };

/**
 * Deliberately carries no pointer to the bytes — the document row is the one
 * source of truth for where its PDF lives, and a durable run may resume long
 * after the request that queued it. A payload-carried key would also let a
 * reindex act on a pointer captured at request time rather than the current one.
 */
export interface PolicyIndexPayload {
  documentId: string;
  tenantId: string;
}

/** Rows per insert batch — keeps a large manual off a single oversized statement. */
const INSERT_BATCH = 200;

/** Embedding input is capped well under Voyage's limit; chunks are ~1.6KB. */
const MAX_EMBED_CHARS = 8_000;

interface PreparedChunk {
  policyNumber: string | null;
  policyTitle: string | null;
  pageNumber: number;
  chunkIndex: number;
  chunkText: string;
  embedInput: string;
}

function embedHeader(opts: {
  documentTitle: string;
  policyNumber: string | null;
  policyTitle: string | null;
}): string {
  const heading = [opts.policyNumber, opts.policyTitle].filter(Boolean).join(" ");
  return heading ? `${opts.documentTitle} — ${heading}` : opts.documentTitle;
}

export async function markPolicyIndexProcessing(
  documentId: string,
  tenantId: string
): Promise<void> {
  const db = await getTenantDb(tenantId);
  await db
    .update(policyDocuments)
    .set({ status: "PROCESSING", errorMessage: null, updatedAt: new Date() })
    .where(eq(policyDocuments.id, documentId));
}

export async function extractAndParsePolicyDocument(
  documentId: string,
  tenantId: string
): Promise<{ chunks: PreparedChunk[]; totalPages: number }> {
  const db = await getTenantDb(tenantId);
  const [doc] = await db
    .select({
      title: policyDocuments.title,
      storageKey: policyDocuments.storageKey,
      storageProvider: policyDocuments.storageProvider,
    })
    .from(policyDocuments)
    .where(eq(policyDocuments.id, documentId))
    .limit(1);

  if (!doc) {
    throw new Error(`Policy document ${documentId} not found in tenant ${tenantId}`);
  }

  // storedRefFromRow validates the provider and asserts the key sits under this
  // tenant's prefix, so a row tampered with elsewhere cannot read another
  // district's object.
  const ref = storedRefFromRow(doc, tenantId);
  if (!ref) {
    throw new PolicyIndexError("This document has no stored file. Re-upload it.");
  }
  const buffer = await getFileBuffer(ref, tenantId);
  const { text: fullText, totalPages, ocr } = await extractPdfPages(buffer);

  if (stripPageMarkers(fullText).trim().length < 200) {
    throw new PolicyIndexError(
      "No readable text could be extracted from this file. If it's a scanned document, enable OCR in AI settings and re-index."
    );
  }
  if (ocr) {
    console.log(`[policy-index] ${documentId} was OCR'd — page citations will be approximate`);
  }

  // Wrapped here rather than in the workflow step that calls this: the step in
  // workflows/policy-index.ts is bundled for an environment without Node.js
  // built-ins, and AsyncLocalStorage is one. Doing it here also covers the
  // local-dev path through runPolicyIndex().
  const sections = await runWithAiUsageContext({ tenantId, trigger: "workflow" }, () =>
    parsePolicySections(fullText, {
      documentTitle: doc.title,
      tenantId,
    })
  );

  const chunks: PreparedChunk[] = [];
  let chunkIndex = 0;

  for (const section of sections) {
    for (const span of chunkTextWithOffsets(section.rawText)) {
      const chunkText = stripPageMarkers(span.text).trim();
      if (!chunkText) continue;

      const pageNumber = pageForOffset(fullText, section.offset + span.start);
      const header = embedHeader({
        documentTitle: doc.title,
        policyNumber: section.policyNumber,
        policyTitle: section.policyTitle,
      });

      chunks.push({
        policyNumber: section.policyNumber,
        policyTitle: section.policyTitle,
        pageNumber: pageNumber || section.startPage,
        chunkIndex: chunkIndex++,
        chunkText,
        embedInput: `${header}\n\n${chunkText}`.slice(0, MAX_EMBED_CHARS),
      });
    }
  }

  if (chunks.length === 0) {
    throw new PolicyIndexError("The document produced no indexable text.");
  }

  console.log(
    `[policy-index] "${doc.title}": ${sections.length} policies → ${chunks.length} chunks across ${totalPages} pages`
  );
  return { chunks, totalPages };
}

export async function embedAndStorePolicyChunks(
  documentId: string,
  prepared: { chunks: PreparedChunk[]; totalPages: number },
  tenantId: string
): Promise<void> {
  const { chunks, totalPages } = prepared;
  const embeddings = await embedTexts(chunks.map((c) => c.embedInput));

  const db = await getTenantDb(tenantId);

  await db.delete(policyChunks).where(eq(policyChunks.documentId, documentId));

  for (let i = 0; i < chunks.length; i += INSERT_BATCH) {
    const batch = chunks.slice(i, i + INSERT_BATCH);
    await db.insert(policyChunks).values(
      batch.map((c, j) => ({
        documentId,
        policyNumber: c.policyNumber,
        policyTitle: c.policyTitle,
        pageNumber: c.pageNumber,
        chunkIndex: c.chunkIndex,
        chunkText: c.chunkText,
        embedding: embeddings[i + j],
      }))
    );
  }

  await db
    .update(policyDocuments)
    .set({
      status: "READY",
      errorMessage: null,
      chunkCount: chunks.length,
      totalPages,
      indexedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(policyDocuments.id, documentId));

  console.log(`[policy-index] document ${documentId} indexed (${chunks.length} chunks)`);
}

export async function markPolicyIndexFailed(
  documentId: string,
  message: string,
  tenantId: string
): Promise<void> {
  const db = await getTenantDb(tenantId);
  await db
    .update(policyDocuments)
    .set({
      status: "ERROR",
      errorMessage: message.slice(0, 1000),
      chunkCount: 0,
      updatedAt: new Date(),
    })
    .where(eq(policyDocuments.id, documentId));
  await db.delete(policyChunks).where(eq(policyChunks.documentId, documentId));
}

/** Run indexing end-to-end (dev inline path and manual retries). */
export async function runPolicyIndex(payload: PolicyIndexPayload): Promise<void> {
  const { documentId, tenantId } = payload;

  await markPolicyIndexProcessing(documentId, tenantId);
  try {
    const prepared = await extractAndParsePolicyDocument(documentId, tenantId);
    await embedAndStorePolicyChunks(documentId, prepared, tenantId);
  } catch (err) {
    // Full detail to the log, a safe summary to the row the admin will read.
    console.error(`[policy-index] document ${documentId} failed:`, err);
    await markPolicyIndexFailed(documentId, displayableIndexError(err), tenantId);
  }
}
