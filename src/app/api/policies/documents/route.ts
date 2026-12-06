/**
 * GET  /api/policies/documents — list the policy library (any tenant member).
 * POST /api/policies/documents — register a just-uploaded manual and start
 *                                indexing (SUPERUSER).
 *
 * POST is the second half of the direct-to-hosted-storage upload begun at
 * /api/storage/upload-token: the browser has already PUT the bytes to Blob and
 * hands us the resulting key. We re-prove the key belongs to this tenant before
 * trusting it — a client-supplied key is otherwise a pointer at any object in a
 * store that serves the whole fleet.
 *
 * Library manuals are always hosted, never Drive, whatever the district's
 * `fileWritesTo` says — see the note on `policyDocuments` in schema.ts.
 */
import { NextRequest, NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { policyDocuments } from "@/lib/db/schema";
import { MAX_UPLOAD_BYTES } from "@/lib/constants";
import { startPolicyIndex } from "@/ee";
import { getTenantId } from "@/lib/tenant";
import { requirePolicyAdmin, requirePolicyReader } from "@/lib/policies/guard";
import { assertKeyForTenant, parseIncomingPolicyKey } from "@/lib/storage/paths";
import { deleteStoredFile, headHostedFile } from "@/lib/storage/files";
import { hostedObjectAlreadyGone } from "@/lib/storage/tenant-store";
import { DEFAULT_STORAGE_PROVIDER } from "@/lib/storage/types";
const TAG = "[/api/policies/documents]";

export async function GET() {
  const result = await requirePolicyReader();
  if ("response" in result) return result.response;
  const { db } = result.ctx;

  const documents = await db
    .select({
      id: policyDocuments.id,
      title: policyDocuments.title,
      fileName: policyDocuments.fileName,
      mimeType: policyDocuments.mimeType,
      fileSize: policyDocuments.fileSize,
      totalPages: policyDocuments.totalPages,
      status: policyDocuments.status,
      errorMessage: policyDocuments.errorMessage,
      chunkCount: policyDocuments.chunkCount,
      indexedAt: policyDocuments.indexedAt,
      createdAt: policyDocuments.createdAt,
      role: policyDocuments.role,
    })
    .from(policyDocuments)
    .orderBy(desc(policyDocuments.createdAt));

  return NextResponse.json({ documents });
}

export async function POST(request: NextRequest) {
  const result = await requirePolicyAdmin();
  if ("response" in result) return result.response;
  const { db, user } = result.ctx;

  const body = (await request.json().catch(() => null)) as {
    storageKey?: string;
    fileName?: string;
    title?: string;
  } | null;

  const storageKey = typeof body?.storageKey === "string" ? body.storageKey.trim() : "";
  const fileName = typeof body?.fileName === "string" ? body.fileName.trim() : "";

  if (!storageKey || !fileName) {
    return NextResponse.json(
      { error: "Missing required fields: storageKey and fileName" },
      { status: 400 }
    );
  }

  const tenantId = user.tenantId ?? (await getTenantId());
  if (!tenantId) {
    return NextResponse.json(
      { error: "Tenant context is missing. Reload the page and try again." },
      { status: 400 }
    );
  }

  // Title defaults to the file name with its extension dropped.
  const rawTitle = typeof body?.title === "string" ? body.title.trim() : "";
  const title = (rawTitle || fileName.replace(/\.[^.]+$/, "")).slice(0, 500);

  try {
    // ORDERING IS LOAD-BEARING: prove the object is ours before touching it.
    //
    // `storageKey` arrives from the client and one Blob store serves every
    // district, so a key we have not vetted is a pointer at any object on the
    // platform. Every rejection below deletes the object to avoid leaving an
    // orphan, which means a rejection that runs before this check is an
    // arbitrary cross-tenant delete. Keep these two first; add new validation
    // after them.
    assertKeyForTenant(storageKey, tenantId);
    if (!parseIncomingPolicyKey(storageKey, tenantId)) {
      return NextResponse.json(
        { error: "Uploaded file is not a Library upload." },
        { status: 400 }
      );
    }

    // Before anything that deletes: a key already registered belongs to a live
    // document, so the only safe answer is 409. Doing this after the type/size
    // checks would let a re-POST of an existing key delete the object out from
    // under its own row — reachable the moment MAX_UPLOAD_BYTES is lowered
    // below something already stored, which leaves the row pointing at nothing
    // and the viewer permanently 502ing.
    const [existing] = await db
      .select({ id: policyDocuments.id })
      .from(policyDocuments)
      .where(eq(policyDocuments.storageKey, storageKey))
      .limit(1);
    if (existing) {
      return NextResponse.json(
        { error: "This file is already in the library." },
        { status: 409 }
      );
    }

    // head() throws a not-found error rather than returning null, so the
    // missing-object case is caught here, where the repo's own predicate can
    // recognise it, and turned into a retryable 400.
    let meta: Awaited<ReturnType<typeof headHostedFile>>;
    try {
      meta = await headHostedFile(tenantId, storageKey);
    } catch (err) {
      if (hostedObjectAlreadyGone(err)) {
        return NextResponse.json(
          { error: "The upload could not be found. Wait a moment and try again." },
          { status: 400 }
        );
      }
      throw err;
    }

    // Storage's view of the type, not the caller's claim: the upload token caps
    // size and content type, but the delegation is minted from what the client
    // declared, so the stored object is the only authority on what landed.
    if (meta.contentType !== "application/pdf") {
      // Safe now: the object is confirmed to be in this district's own prefix.
      await deleteStoredFile({ kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key: storageKey }, tenantId).catch((err) =>
        console.error(`${TAG} cleanup of rejected non-PDF ${storageKey} failed:`, err)
      );
      return NextResponse.json(
        { error: "Policy documents must be PDFs." },
        { status: 400 }
      );
    }

    if (meta.size > MAX_UPLOAD_BYTES) {
      await deleteStoredFile({ kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key: storageKey }, tenantId).catch((err) =>
        console.error(`${TAG} cleanup of oversized ${storageKey} failed:`, err)
      );
      return NextResponse.json(
        {
          error: `File exceeds the ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.`,
        },
        { status: 413 }
      );
    }

    const [document] = await db
      .insert(policyDocuments)
      .values({
        title,
        fileName,
        storageKey,
        storageProvider: DEFAULT_STORAGE_PROVIDER,
        mimeType: meta.contentType,
        fileSize: meta.size,
        status: "PENDING",
        uploadedBy: user.id,
      })
      .returning();

    // Indexing is long-running (extract → parse → embed), so it runs durably.
    // A start() failure leaves the row PENDING with a message rather than
    // pretending the upload failed — the file is safely stored either way.
    try {
      await startPolicyIndex({ documentId: document.id, tenantId });
    } catch (err) {
      console.error(`${TAG} failed to start indexing for ${document.id}:`, err);
      await db
        .update(policyDocuments)
        .set({
          status: "ERROR",
          errorMessage: "Indexing could not be started. Use Reindex to try again.",
          updatedAt: new Date(),
        })
        .where(eq(policyDocuments.id, document.id));
      return NextResponse.json({
        document: {
          ...document,
          status: "ERROR",
          errorMessage: "Indexing could not be started. Use Reindex to try again.",
        },
      });
    }

    return NextResponse.json({ document });
  } catch (err) {
    console.error(`${TAG} failed:`, err);
    const message = err instanceof Error ? err.message : String(err);
    const missingTable =
      message.includes("policy_documents") &&
      (message.includes("does not exist") || message.includes("relation"));
    // The unique index on storage_key: the same upload registered twice.
    const duplicate =
      message.includes("policy_documents_storage_key_idx") ||
      message.includes("duplicate key");
    if (duplicate) {
      return NextResponse.json(
        { error: "This file is already in the library." },
        { status: 409 }
      );
    }
    return NextResponse.json(
      {
        error: missingTable
          ? "Library database tables are not set up for this district yet. A platform admin needs to run tenant migrations."
          : "Could not register the uploaded document.",
      },
      { status: 502 }
    );
  }
}
